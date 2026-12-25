/*
 * The editor shell controller: composes layout, dialogs, media import and clip
 * tasks for one open editor route, owns project-level operations (save,
 * history, pages, sequences and nested-sequence navigation) and presents
 * command results. Components read it from context.
 */
import { getContext, setContext, tick } from 'svelte';
import { z } from 'zod';
import { goto } from '$app/navigation';
import type { ReadonlyURL } from '$app/state';
import { m } from '#lib/paraglide/messages.js';
import { resolveAppPath } from '#lib/app-path.ts';
import { showToast } from '#lib/toast.ts';
import { isAbortError, toUserMessage } from '#lib/errors.ts';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { editorCommands } from '../commands/registry';
import type { EditorCommandArguments, EditorCommandResult } from '../commands/types';
import type { TextVoiceRequest } from '../local-ai/types';
import { mediaTaskId, mediaTasks } from '../media/media-tasks.svelte';
import { duplicateProject, exportProjectFile } from '../project/project-operations';
import { shuttleScrubResume } from '../preview/shuttle-scrub-resume.svelte';
import { createSequence, duplicateSequence, switchSequence } from '../sequences/sequence-actions';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import {
	restoreTabSelection,
	stashTabSelection,
	tabSelectionKey
} from '../sequences/tab-selection';
import { emitEditorSound } from '../sounds/editor-sounds';
import { colorPreviewStore } from '../effects/color-preview-store.svelte';
import { editorWorkspace, type EditorWorkspaceId } from '../workspaces/editor-workspace.svelte';
import { addAdjustmentLayer, setCurrentFrame } from '../timeline/actions/items';
import { transitionsStore } from '../timeline/actions/transitions.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { colorClipAtFrame, isColorTimelineItem } from '../timeline/color-mini-timeline';
import { expandSelectionWithLinkedItems } from '../timeline/utils/linked-items';
import { inspectorView } from '../inspector/inspector-view.svelte';
import type { Project } from '../project/types';
import { EditorDialogs } from './editor-dialogs.svelte';
import { EditorLayout } from './editor-layout.svelte';
import { EditorTasks } from './editor-tasks.svelte';
import { EditorAgentPresence } from './agent-presence.svelte';
import { MediaImportController } from './media-import-controller.svelte';
import { mediaPool } from '../media/pool.svelte';
import { captureSnapshot } from '../timeline/commands/snapshot.svelte';

export interface EditorShellEnvironment {
	readonly projectId: string;
	readonly cloudStorage: boolean;
	readonly workspaceId: string | undefined;
	readonly url: ReadonlyURL;
	readonly project: Project | null;
}

const SHELL_CONTEXT = Symbol('video-editor-shell');
/** A next step is a choice, so it stays a little longer than a plain notice. */
const NEXT_STEP_MS = 8000;

/** The part of a successful `clip.createCompound` result that opens the new sequence. */
const nestedSequenceResult = z.object({
	ok: z.literal(true),
	compositionId: z.string().min(1)
});

/** A background task that failed, listed in the status chip until dismissed. */
export interface EditorTaskFailure {
	id: string;
	label: string;
	message: string;
}

export class EditorShell {
	readonly env: EditorShellEnvironment;
	readonly layout = new EditorLayout();
	readonly dialogs = new EditorDialogs();
	readonly imports: MediaImportController;
	readonly tasks: EditorTasks;
	readonly agent = new EditorAgentPresence();
	taskFailures = $state.raw<EditorTaskFailure[]>([]);
	/** The project title in the header is an inline name field while true. */
	renaming = $state(false);
	colorGradeScope = $state<'clip' | 'sequence'>('clip');
	textVoiceRequest = $state<TextVoiceRequest | null>(null);
	/**
	 * Sequences the open nested sequence was entered from, nearest last. The
	 * sequence switcher shows the nearest one as a "Back to" breadcrumb.
	 */
	parentSequenceIds = $state.raw<Array<string | null>>([]);
	#tabSelectionMemory = new Map<string, string[]>();
	#lastTabSelectionKey = tabSelectionKey(sequenceStore.activeSequenceId);

	/**
	 * The id and output canvas of the project as rendered. Reactive readers use
	 * this; the full render project deep-copies the timeline, so it is built
	 * only when an export starts (`buildRenderProject`).
	 */
	readonly renderTarget = $derived.by(() => {
		const project = this.env.project;
		if (!project) return null;
		const activeSequence = sequenceStore.activeSequence;
		return {
			id: project.id,
			metadata: activeSequence
				? {
						width: activeSequence.width,
						height: activeSequence.height,
						fps: activeSequence.fps
					}
				: project.metadata
		};
	});

	/** The project as rendered and exported: the active sequence's canvas and timeline. */
	buildRenderProject(): Project | null {
		const project = this.env.project;
		if (!project) return null;
		const activeSequence = sequenceStore.activeSequence;
		return {
			...project,
			name: activeSequence?.name ?? project.name,
			metadata: activeSequence
				? {
						width: activeSequence.width,
						height: activeSequence.height,
						fps: activeSequence.fps,
						backgroundColor: activeSequence.backgroundColor ?? '#000000'
					}
				: project.metadata,
			timeline: {
				tracks: $state.snapshot(timelineStore.tracks),
				items: $state.snapshot(timelineStore.items),
				transitions: $state.snapshot(transitionsStore.list),
				markers: $state.snapshot(timelineStore.markers),
				inPoint: timelineStore.inPoint ?? undefined,
				outPoint: timelineStore.outPoint ?? undefined,
				compositions: $state.snapshot(sequenceStore.compositions),
				topLevelSequenceIds: [...sequenceStore.topLevelSequenceIds]
			}
		};
	}

	constructor(env: EditorShellEnvironment) {
		this.env = env;
		this.imports = new MediaImportController(env, this.dialogs, () => {
			this.layout.mediaPanelView = 'project';
			this.layout.openLeftPanel('media');
		});
		const imports = this.imports;
		this.tasks = new EditorTasks(
			{
				get projectId() {
					return env.projectId;
				},
				get importAsset() {
					return imports.projectAssetImporter;
				}
			},
			this.dialogs
		);
	}

	/** Applies a command result for a UI invocation: autosave, sound and notice. */
	presentCommandResult = (result: EditorCommandResult): void => {
		if (result.sound) emitEditorSound(result.sound, editorSession.clock.isPlaying);
		if (result.changed) editorSession.scheduleAutosave();
		if (result.ok) {
			const { next } = result;
			if (result.notice)
				showToast(
					result.notice,
					result.tone ?? 'success',
					next
						? {
								duration: NEXT_STEP_MS,
								closeButton: true,
								actionLabel: next.label,
								onAction: () => this.run(next.commandId, next.args)
							}
						: result.undoable
							? {
									actionLabel: m.common_undo(),
									onAction: () => this.run('history.undo')
								}
							: undefined
				);
			return;
		}
		if (!result.silent && result.message) showToast(result.message, result.tone ?? 'error');
	};

	/** Runs a registered command from a menu or button. */
	run(id: string, args: EditorCommandArguments = {}): void {
		void editorCommands.invoke(id, args);
	}

	scheduleAutosave = (): void => {
		editorSession.scheduleAutosave();
	};

	// Selection across sequence tabs ----------------------------------------------

	/**
	 * Per-tab selection memory (FreeCut SequenceViewState parity): playhead,
	 * zoom and scroll round-trip through the sequence store; selection is
	 * stashed on tab switch and the incoming tab's working selection restored.
	 */
	syncTabSelection = (): void => {
		const activeKey = tabSelectionKey(sequenceStore.activeSequenceId);
		const validIds = new Set(timelineStore.items.map((item) => item.id));
		if (activeKey === this.#lastTabSelectionKey) {
			const valid = editorSelection.itemIds.filter((id) => validIds.has(id));
			const primary =
				editorSelection.itemId && validIds.has(editorSelection.itemId)
					? editorSelection.itemId
					: (valid[0] ?? null);
			editorSelection.selectItems(valid, primary);
			return;
		}
		stashTabSelection(this.#tabSelectionMemory, this.#lastTabSelectionKey, editorSelection.itemIds);
		this.#lastTabSelectionKey = activeKey;
		editorSelection.selectItems(
			restoreTabSelection(this.#tabSelectionMemory, this.#lastTabSelectionKey, validIds)
		);
	};

	switchSequence = (sequenceId: string | null): boolean => {
		shuttleScrubResume.cancel();
		editorSession.pausePlayback();
		if (!switchSequence(sequenceId)) return false;
		editorSession.syncTimelineClock();
		this.syncTabSelection();
		return true;
	};

	/** Switches between the Edit and Color pages. */
	changeWorkspace(workspace: EditorWorkspaceId): void {
		if (workspace === editorWorkspace.current) return;
		colorPreviewStore.setComparisonMode('after');
		shuttleScrubResume.cancel();
		editorSession.pausePlayback();
		editorWorkspace.set(workspace);
		if (workspace === 'color') this.#selectColorClipAtPlayhead();
		emitEditorSound('select', false);
	}

	/** The Color page opens on the clip under the playhead when nothing gradeable is selected. */
	#selectColorClipAtPlayhead(): void {
		const selected = editorSelection.itemId
			? timelineStore.itemById.get(editorSelection.itemId)
			: undefined;
		if (selected && isColorTimelineItem(selected)) return;
		const clip = colorClipAtFrame(
			timelineStore.items,
			timelineStore.tracks,
			timelineStore.currentFrame
		);
		if (clip) editorSelection.selectItem(clip.id);
	}

	/** Opens a sequence tab directly; the breadcrumb no longer applies. */
	showSequence = (sequenceId: string | null): boolean => {
		if (!this.switchSequence(sequenceId)) return false;
		this.parentSequenceIds = [];
		return true;
	};

	/** Opens a nested sequence as a tab, remembering the sequence it was opened from. */
	openSequence = (compositionId: string): boolean => {
		const parentId = sequenceStore.activeSequenceId;
		if (parentId === compositionId) return true;
		if (!sequenceStore.compositionById.has(compositionId)) return false;
		sequenceStore.promoteToTab(compositionId);
		if (!this.switchSequence(compositionId)) return false;
		this.parentSequenceIds = [...this.parentSequenceIds, parentId];
		return true;
	};

	/** Returns to the sequence the open nested sequence was entered from. */
	returnToParentSequence = (): boolean => {
		const parentId = this.parentSequenceIds.at(-1);
		if (parentId === undefined) return false;
		if (!this.switchSequence(parentId)) return false;
		this.parentSequenceIds = this.parentSequenceIds.slice(0, -1);
		return true;
	};

	/**
	 * The Animate tab's scene action: opens the selected nested sequence, or
	 * nests the selection and opens the new sequence in the timeline.
	 */
	animateSelection = async (): Promise<void> => {
		const ids = editorSelection.ids;
		const selected = ids.length === 1 ? timelineStore.itemById.get(ids[0]!) : undefined;
		if (selected?.compositionId) {
			this.run('sequence.open', { compositionId: selected.compositionId });
			return;
		}
		const created = nestedSequenceResult.safeParse(
			await editorCommands.invoke('clip.createCompound', { itemIds: ids })
		);
		if (created.success) this.run('sequence.open', { compositionId: created.data.compositionId });
	};

	/** Creates a sequence, opens it and returns its id. */
	createSequence(name?: string): string {
		const id = createSequence(name);
		if (this.showSequence(id)) editorSession.scheduleAutosave();
		return id;
	}

	/** Duplicates a sequence (default: the open one), opens the copy and returns its id. */
	duplicateSequence(sourceId?: string, name?: string): string | null {
		const duplicateId = duplicateSequence(
			sourceId ?? sequenceStore.activeSequence?.id ?? null,
			name
		);
		if (duplicateId && this.showSequence(duplicateId)) editorSession.scheduleAutosave();
		return duplicateId;
	}

	// Project ------------------------------------------------------------------

	get #storageRef() {
		return {
			projectId: this.env.projectId,
			storage: this.env.cloudStorage ? ('cloud' as const) : ('local' as const),
			workspaceId: this.env.workspaceId ?? ''
		};
	}

	#reportFailure(label: string, message: string): void {
		this.taskFailures = [
			...this.taskFailures.slice(-4),
			{ id: crypto.randomUUID(), label, message }
		];
	}

	dismissFailure(id: string): void {
		this.taskFailures = this.taskFailures.filter((failure) => failure.id !== id);
	}

	/** Saves, then copies the project in the same storage; a toast opens the copy. */
	async duplicate(): Promise<void> {
		const project = this.env.project;
		if (!project) return;
		try {
			await editorSession.saveNow();
			const copy = await duplicateProject(this.#storageRef);
			const query = this.env.cloudStorage ? '?storage=cloud' : '';
			showToast(m.video_editor_duplicate_done({ name: copy.name }), 'success', {
				actionLabel: m.video_editor_export_open(),
				onAction: () => void goto(resolveAppPath(`/video-editor/${copy.projectId}${query}`))
			});
		} catch (error) {
			showToast(toUserMessage(error, m.video_editor_duplicate_failed()), 'error');
		}
	}

	/** True while Quick trim's Export checks whether the result can be copied as is. */
	instantExportPending = $state(false);

	/**
	 * Quick trim's Export: when the result is a pure copy of the source, queue a
	 * "Same as source" export at once; the header pill and the finished toast
	 * report it. Anything else opens the Export dialog.
	 */
	async exportInstantly(): Promise<void> {
		const project = this.env.project;
		if (!project || this.instantExportPending) return;
		this.instantExportPending = true;
		try {
			const [{ buildInstantSourceJob }, { createExportableSequences }, { renderQueueStore }] =
				await Promise.all([
					import('../export/source-export'),
					import('../export/exportable-sequences'),
					import('../export/render-queue-store')
				]);
			const activeId = sequenceStore.activeSequenceId;
			const sequences = createExportableSequences(
				$state.snapshot(project),
				captureSnapshot(),
				activeId
			);
			const target = sequences.find(({ id }) => id === activeId) ?? sequences[0];
			const job = target
				? await buildInstantSourceJob({
						project: target.project,
						media: mediaPool.mediaList,
						mediaStatuses: Object.fromEntries(
							mediaPool.order.map((id) => [id, mediaPool.entry(id)?.status])
						)
					})
				: null;
			if (job) renderQueueStore.enqueue([job]);
			else this.dialogs.openExport();
		} catch {
			this.dialogs.openExport();
		} finally {
			this.instantExportPending = false;
		}
	}

	/** Saves the project as a project file; progress and Cancel live in the status chip. */
	async exportProjectFile(): Promise<void> {
		const project = this.env.project;
		if (!project) return;
		const taskId = mediaTaskId('project-export', project.id);
		if (mediaTasks.get(taskId)) return;
		const controller = new AbortController();
		const revision = mediaTasks.start({
			id: taskId,
			kind: 'project-export',
			label: project.name,
			progress: 0,
			onCancel: () => controller.abort()
		});
		try {
			await editorSession.saveNow();
			await exportProjectFile({
				...this.#storageRef,
				name: project.name,
				signal: controller.signal,
				onProgress: (progress) =>
					mediaTasks.update(taskId, { progress: progress.percent / 100 }, revision)
			});
			showToast(m.video_editor_project_bundle_exported({ name: project.name }), 'success');
		} catch (error) {
			if (!isAbortError(error))
				this.#reportFailure(
					m.video_editor_task_project_export(),
					toUserMessage(error, m.video_editor_project_export_failed())
				);
		} finally {
			mediaTasks.finish(taskId, revision);
		}
	}

	save(): void {
		if (!this.env.project) return;
		void editorSession.saveNow().catch(() => showToast(m.common_save_failed(), 'error'));
	}

	async retrySave(): Promise<void> {
		try {
			await editorSession.saveNow();
			if (editorSession.loadError && editorSession.project?.id !== this.env.projectId) {
				await editorSession.load(
					this.env.projectId,
					this.env.cloudStorage ? (this.env.workspaceId ?? '') : ''
				);
			}
		} catch {
			showToast(m.common_save_failed(), 'error');
		}
	}

	/** The Composer, opened with an exported Workspace Media item attached. */
	composerMediaHref(workspaceId: string, mediaId: string): string {
		const query = new URLSearchParams({
			workspace_id: workspaceId,
			media_id: mediaId
		});
		const returnPublicationId = this.env.url.searchParams.get('return')?.trim();
		const path = returnPublicationId
			? `/publications/${encodeURIComponent(returnPublicationId)}`
			: '/';
		return resolveAppPath(`${path}?${query}`);
	}

	createSequenceColorGrade = (): string | null => {
		const existing = timelineStore.items.find(
			(item) => item.type === 'adjustment' && item.sequenceColorGrade
		);
		if (existing) return existing.id;
		const durationInFrames = Math.max(
			1,
			...timelineStore.items.map((item) => item.from + item.durationInFrames)
		);
		const id = addAdjustmentLayer(m.video_editor_color_workspace(), {
			frame: 0,
			durationInFrames,
			sequenceColorGrade: true
		});
		editorSession.scheduleAutosave();
		return id;
	};

	// Inserted content ---------------------------------------------------------

	selectInserted = (itemId: string): void => {
		editorSelection.selectItem(itemId);
		editorSession.scheduleAutosave();
	};

	onTextInserted = (itemId: string): void => {
		this.selectInserted(itemId);
		inspectorView.typeOver = itemId;
	};

	onGeneratedAudioInserted = (itemId: string): void => {
		editorSelection.selectItems(
			timelineStore.linkedSelectionEnabled
				? expandSelectionWithLinkedItems(timelineStore.items, [itemId])
				: [itemId],
			itemId
		);
		editorSession.scheduleAutosave();
		showToast(m.video_editor_local_ai_added(), 'success');
	};

	onVoiceoverInserted = (itemId: string): void => {
		this.selectInserted(itemId);
		showToast(m.video_editor_voiceover_added(), 'success');
	};

	onRecordingInserted = (itemId: string): void => {
		editorSelection.selectItem(itemId);
		const inserted = timelineStore.itemById.get(itemId);
		if (inserted) {
			setCurrentFrame(inserted.from);
			void tick().then(() =>
				document
					.querySelector<HTMLElement>(`[data-track="${CSS.escape(inserted.trackId)}"]`)
					?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
			);
		}
		editorSession.scheduleAutosave();
		showToast(m.video_editor_recording_inserted(), 'success');
	};

	onTranscriptTextInserted = (itemId: string): void => {
		this.selectInserted(itemId);
		inspectorView.tab = 'edit';
		if (this.layout.rightSidebarCollapsed) this.layout.toggleRightSidebar();
		this.layout.mobileEditPane = 'tools';
	};

	openTextVoice = (itemId: string, text: string): void => {
		this.textVoiceRequest = {
			id: crypto.randomUUID(),
			sourceTextItemId: itemId,
			text
		};
		this.layout.openLeftPanel('generate');
		this.layout.mobileEditPane = 'assets';
	};
}

export function setEditorShell(shell: EditorShell): EditorShell {
	return setContext(SHELL_CONTEXT, shell);
}

export function getEditorShell(): EditorShell {
	return getContext<EditorShell>(SHELL_CONTEXT);
}
