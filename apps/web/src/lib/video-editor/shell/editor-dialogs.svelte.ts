/*
 * Open state for the editor's dialogs. Each dialog module loads on first use
 * and stays mounted afterwards so close animations and internal state survive.
 */
import type { UnsupportedAudioImportRequest } from '../media/import.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';

export type SpeechCleanupMode = 'recording' | 'fillers' | 'silence';
export type EditorDialogId =
	| 'export'
	| 'settings'
	| 'shortcuts'
	| 'projectSettings'
	| 'history'
	| 'recording'
	| 'speechCleanup'
	| 'embeddedSubtitles'
	| 'findClips'
	| 'unsupportedAudio';

function isSpeechMedia(id: string): boolean {
	const type = timelineStore.itemById.get(id)?.type;
	return type === 'video' || type === 'audio';
}

export class EditorDialogs {
	settingsOpen = $state(false);
	shortcutsOpen = $state(false);
	projectSettingsOpen = $state(false);
	historyOpen = $state(false);
	recordingOpen = $state(false);
	speechCleanupOpen = $state(false);
	speechCleanupMode = $state<SpeechCleanupMode>('recording');
	embeddedSubtitlesOpen = $state(false);
	embeddedSubtitleMedia = $state.raw<MediaMetadata | null>(null);
	findClipsOpen = $state(false);
	findClipsMedia = $state.raw<MediaMetadata | null>(null);
	unsupportedAudioRequest = $state.raw<UnsupportedAudioImportRequest | null>(null);
	/** Increments to ask the export dialog to open; the dialog loads on first request. */
	exportRequest = $state(0);
	/** `post` opens the export dialog to send the result to a post. */
	exportIntent = $state<'download' | 'post'>('download');
	#loaded = $state<Partial<Record<EditorDialogId, true>>>({});
	#speechCleanupTargetIds = $state.raw<string[] | null>(null);
	#unsupportedAudioResolve: ((decision: 'import' | 'cancel') => void) | null = null;

	/** Media items the cleanup dialog works on: explicit targets, the selection, or every clip. */
	readonly speechCleanupItemIds = $derived.by(() => {
		const targets = (this.#speechCleanupTargetIds ?? []).filter(isSpeechMedia);
		if (targets.length > 0) return targets;
		const selected = editorSelection.ids.filter(isSpeechMedia);
		if (selected.length > 0) return selected;
		return timelineStore.items
			.filter((item) => item.type === 'video' || item.type === 'audio')
			.map((item) => item.id);
	});

	/** Whether a dialog's module has been requested and should stay mounted. */
	loaded(id: EditorDialogId): boolean {
		return this.#loaded[id] === true;
	}

	#load(id: EditorDialogId): void {
		if (!this.#loaded[id]) this.#loaded = { ...this.#loaded, [id]: true };
	}

	openExport(intent: 'download' | 'post' = 'download'): void {
		this.#load('export');
		this.exportIntent = intent;
		this.exportRequest += 1;
	}

	openSettings(): void {
		this.#load('settings');
		this.settingsOpen = true;
	}

	openShortcuts(): void {
		this.#load('shortcuts');
		this.shortcutsOpen = true;
	}

	openProjectSettings(): void {
		this.#load('projectSettings');
		this.projectSettingsOpen = true;
	}

	openHistory(): void {
		this.#load('history');
		this.historyOpen = true;
	}

	openRecording(): void {
		this.#load('recording');
		this.recordingOpen = true;
	}

	openSpeechCleanup(mode: SpeechCleanupMode, itemIds: readonly string[] | null = null): void {
		editorSession.pausePlayback();
		this.#load('speechCleanup');
		this.#speechCleanupTargetIds = itemIds ? [...itemIds] : null;
		this.speechCleanupMode = mode;
		this.speechCleanupOpen = true;
	}

	setSpeechCleanupOpen(open: boolean): void {
		this.speechCleanupOpen = open;
		if (!open) this.#speechCleanupTargetIds = null;
	}

	openEmbeddedSubtitles(media: MediaMetadata): void {
		this.#load('embeddedSubtitles');
		this.embeddedSubtitleMedia = media;
		this.embeddedSubtitlesOpen = true;
	}

	openFindClips(media: MediaMetadata): void {
		this.#load('findClips');
		this.findClipsMedia = media;
		this.findClipsOpen = true;
	}

	/** True when a modal surface should keep Escape for itself. */
	get modalOpen(): boolean {
		return (
			this.settingsOpen ||
			this.shortcutsOpen ||
			this.projectSettingsOpen ||
			this.historyOpen ||
			this.recordingOpen
		);
	}

	requestUnsupportedAudioDecision = (
		request: UnsupportedAudioImportRequest
	): Promise<'import' | 'cancel'> => {
		this.resolveUnsupportedAudioDecision('cancel');
		this.#load('unsupportedAudio');
		this.unsupportedAudioRequest = request;
		return new Promise((resolve) => {
			this.#unsupportedAudioResolve = resolve;
		});
	};

	resolveUnsupportedAudioDecision(decision: 'import' | 'cancel'): void {
		const resolve = this.#unsupportedAudioResolve;
		this.#unsupportedAudioResolve = null;
		this.unsupportedAudioRequest = null;
		resolve?.(decision);
	}
}
