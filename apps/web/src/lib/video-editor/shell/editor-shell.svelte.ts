/*
 * The editor shell controller: composes layout, dialogs, media import, clip
 * tasks and Motion navigation for one open editor route, owns project-level
 * operations (save, history, send to OpenPost, sequences) and presents
 * command results. Components read it from context.
 */
import { getContext, setContext, tick } from 'svelte';
import { m } from '$lib/paraglide/messages';
import { resolveAppPath } from '$lib/app-path';
import { showToast } from '$lib/toast';
import { isAbortError, toUserMessage } from '../errors';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { editorCommands } from '../commands/registry';
import type { EditorCommandArguments, EditorCommandResult } from '../commands/types';
import type { TextVoiceRequest } from '../local-ai/types';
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

export class EditorShell {
	readonly env: EditorShellEnvironment;
	readonly layout = new EditorLayout();
	readonly dialogs = new EditorDialogs();
	readonly imports: MediaImportController;
	readonly tasks: EditorTasks;
	readonly motion: MotionWorkspace;
	colorGradeScope = $state<'clip' | 'sequence'>('clip');
	editInspectorTab = $state<EditInspectorTab>('properties');
	textVoiceRequest = $state<TextVoiceRequest | null>(null);
	sending = $state(false);
	sentExport = $state<{ composerHref: string } | null>(null);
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
		this.sentExport = null;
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
			this.sentExport = {
				composerHref: this.#composerMediaHref(workspaceId, uploaded.mediaId)
			};
			showToast(m.video_editor_sent(), 'success');
		} catch (err) {
			if (!isAbortError(err)) showToast(toUserMessage(err, m.video_editor_send_failed()), 'error');
		} finally {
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
