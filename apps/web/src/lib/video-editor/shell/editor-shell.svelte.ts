/*
 * The editor shell controller: composes layout, dialogs, media import, clip
 * tasks and Motion navigation for one open editor route, owns project-level
 * operations (save, history, send to OpenPost, sequences) and presents
 * command results. Components read it from context.
 */
import { getContext, setContext, tick } from 'svelte';
import { goto } from '$app/navigation';
import { m } from '$lib/paraglide/messages';
import { resolveAppPath } from '$lib/app-path';
import { showToast } from '$lib/toast';
import { isAbortError, toUserMessage } from '../errors';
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
import { addAdjustmentLayer, setCurrentFrame } from '../timeline/actions/items';
import { transitionsStore } from '../timeline/actions/transitions.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { expandSelectionWithLinkedItems } from '../timeline/utils/linked-items';
import type { EditInspectorTab } from '../components/edit-inspector-tabs';
import type { Project } from '../project/types';
import { EditorDialogs } from './editor-dialogs.svelte';
import { EditorLayout } from './editor-layout.svelte';
import { EditorTasks } from './editor-tasks.svelte';
import { EditorAgentPresence } from './agent-presence.svelte';
import { MediaImportController } from './media-import-controller.svelte';
import { MotionWorkspace } from './motion-workspace.svelte';

export interface EditorShellEnvironment {
	readonly projectId: string;
	readonly cloudStorage: boolean;
	readonly workspaceId: string | undefined;
	readonly url: URL;
	readonly project: Project | null;
}

const SHELL_CONTEXT = Symbol('video-editor-shell');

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
	readonly motion: MotionWorkspace;
	readonly agent = new EditorAgentPresence();
	taskFailures = $state.raw<EditorTaskFailure[]>([]);
	/** The project title in the header is an inline name field while true. */
	renaming = $state(false);
	colorGradeScope = $state<'clip' | 'sequence'>('clip');
	editInspectorTab = $state<EditInspectorTab>('properties');
	textVoiceRequest = $state<TextVoiceRequest | null>(null);
	sending = $state(false);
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
				? { width: activeSequence.width, height: activeSequence.height, fps: activeSequence.fps }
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
		this.motion = new MotionWorkspace(this.switchSequence);
	}

	/** Applies a command result for a UI invocation: autosave, sound and notice. */
	presentCommandResult = (result: EditorCommandResult): void => {
		if (result.sound) emitEditorSound(result.sound, editorSession.clock.isPlaying);
		if (result.ok) {
			if (result.changed) editorSession.scheduleAutosave();
			if (result.notice) showToast(result.notice, result.tone ?? 'success');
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

	createSequence(): void {
		if (this.switchSequence(createSequence())) editorSession.scheduleAutosave();
	}

	duplicateActiveSequence(): void {
		const active = sequenceStore.activeSequence;
		if (!active) return;
		const duplicateId = duplicateSequence(active.id);
		if (duplicateId && this.switchSequence(duplicateId)) editorSession.scheduleAutosave();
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
				actionLabel: m.video_editor_duplicate_open(),
				onAction: () => void goto(resolveAppPath(`/video-editor/${copy.projectId}${query}`))
			});
		} catch (error) {
			showToast(toUserMessage(error, m.video_editor_duplicate_failed()), 'error');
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
		void editorSession.saveNow().catch(() => showToast(m.video_editor_save_failed(), 'error'));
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
			showToast(m.video_editor_save_failed(), 'error');
		}
	}

	#composerMediaHref(workspaceId: string, mediaId: string): string {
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

	async sendToOpenPost(): Promise<void> {
		const workspaceId = this.env.workspaceId;
		if (!workspaceId || !this.env.project) return;
		this.sending = true;
		const taskId = mediaTaskId('send-to-openpost', this.env.project.id);
		const revision = mediaTasks.start({
			id: taskId,
			kind: 'send-to-openpost',
			label: this.env.project.name
		});
		try {
			editorSession.pausePlayback();
			await editorSession.saveNow();
			const project = this.buildRenderProject();
			if (!project) return;
			const [{ renderVideoExport }, { sendToOpenPost }] = await Promise.all([
				import('../media/render-execution'),
				import('../send-to-openpost')
			]);
			const result = await renderVideoExport(project, {
				format: 'mp4',
				codec: 'avc',
				width: project.metadata.width,
				height: project.metadata.height,
				subtitleMode: 'burn'
			});
			const uploaded = await sendToOpenPost({
				workspaceId,
				blob: result.blob,
				fileName: result.fileName
			});
			const composerHref = this.#composerMediaHref(workspaceId, uploaded.mediaId);
			showToast(m.video_editor_sent(), 'success', {
				actionLabel: m.video_editor_open_composer(),
				onAction: () => void goto(composerHref)
			});
		} catch (err) {
			if (!isAbortError(err))
				this.#reportFailure(
					m.video_editor_task_sending(),
					toUserMessage(err, m.video_editor_send_failed())
				);
		} finally {
			mediaTasks.finish(taskId, revision);
			this.sending = false;
		}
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
		this.editInspectorTab = 'properties';
		if (this.layout.rightSidebarCollapsed) this.layout.toggleRightSidebar();
		this.layout.mobileEditPane = 'tools';
	};

	openTextVoice = (itemId: string, text: string): void => {
		this.textVoiceRequest = {
			id: crypto.randomUUID(),
			sourceTextItemId: itemId,
			text
		};
		this.layout.leftPanel = 'ai';
		this.layout.mobileEditPane = 'assets';
	};

	onSpeechCleanupApplied = (
		removedCount: number,
		appliedMode = this.dialogs.speechCleanupMode
	): void => {
		editorSession.scheduleAutosave();
		showToast(
			appliedMode === 'recording'
				? m.recording_cleanup_applied()
				: removedCount === 1
					? m.video_editor_cleanup_done_one()
					: m.video_editor_cleanup_done_many({ count: removedCount }),
			'success'
		);
	};
}

export function setEditorShell(shell: EditorShell): EditorShell {
	return setContext(SHELL_CONTEXT, shell);
}

export function getEditorShell(): EditorShell {
	return getContext<EditorShell>(SHELL_CONTEXT);
}
