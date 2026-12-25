/*
 * Open state for the editor's dialogs. Each dialog module loads on first use
 * and stays mounted afterwards so close animations and internal state survive.
 * Opening one dialog closes the others, so a dialog whose module loads late
 * never appears under or over the one the user opened next.
 */
import type { UnsupportedAudioImportRequest } from '../media/import.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';

export type EditorDialogId =
	| 'export'
	| 'settings'
	| 'shortcuts'
	| 'projectSettings'
	| 'history'
	| 'recording'
	| 'embeddedSubtitles'
	| 'findClips'
	| 'unsupportedAudio';

export type EditorSettingsSection = 'general' | 'timeline' | 'ai' | 'models' | 'storage';

export class EditorDialogs {
	settingsOpen = $state(false);
	settingsSection = $state<EditorSettingsSection>('general');
	shortcutsOpen = $state(false);
	projectSettingsOpen = $state(false);
	historyOpen = $state(false);
	recordingOpen = $state(false);
	embeddedSubtitlesOpen = $state(false);
	embeddedSubtitleMedia = $state.raw<MediaMetadata | null>(null);
	findClipsOpen = $state(false);
	findClipsMedia = $state.raw<MediaMetadata | null>(null);
	unsupportedAudioRequest = $state.raw<UnsupportedAudioImportRequest | null>(null);
	/** Increments to ask the export dialog to open; the dialog loads on first request. */
	exportRequest = $state(0);
	/** `post` opens the export dialog to send the result to a post. */
	exportIntent = $state<'download' | 'post'>('download');
	/** Increments to ask an open export dialog to close. */
	exportCloseRequest = $state(0);
	#loaded = $state<Partial<Record<EditorDialogId, true>>>({});
	#unsupportedAudioResolve: ((decision: 'import' | 'cancel') => void) | null = null;
	#unsupportedAudioTurn: Promise<void> = Promise.resolve();

	/** Whether a dialog's module has been requested and should stay mounted. */
	loaded(id: EditorDialogId): boolean {
		return this.#loaded[id] === true;
	}

	#load(id: EditorDialogId): void {
		if (!this.#loaded[id]) this.#loaded = { ...this.#loaded, [id]: true };
	}

	#closeOthers(keep: EditorDialogId): void {
		if (keep !== 'settings') this.settingsOpen = false;
		if (keep !== 'shortcuts') this.shortcutsOpen = false;
		if (keep !== 'projectSettings') this.projectSettingsOpen = false;
		if (keep !== 'history') this.historyOpen = false;
		if (keep !== 'recording') this.recordingOpen = false;
		if (keep !== 'embeddedSubtitles') this.embeddedSubtitlesOpen = false;
		if (keep !== 'findClips') this.findClipsOpen = false;
		if (keep !== 'export' && this.#loaded.export) this.exportCloseRequest += 1;
	}

	openExport(intent: 'download' | 'post' = 'download'): void {
		this.#closeOthers('export');
		this.#load('export');
		this.exportIntent = intent;
		this.exportRequest += 1;
	}

	openSettings(section?: EditorSettingsSection): void {
		this.#closeOthers('settings');
		this.#load('settings');
		if (section) this.settingsSection = section;
		this.settingsOpen = true;
	}

	openShortcuts(): void {
		this.#closeOthers('shortcuts');
		this.#load('shortcuts');
		this.shortcutsOpen = true;
	}

	openProjectSettings(): void {
		this.#closeOthers('projectSettings');
		this.#load('projectSettings');
		this.projectSettingsOpen = true;
	}

	openHistory(): void {
		this.#closeOthers('history');
		this.#load('history');
		this.historyOpen = true;
	}

	openRecording(): void {
		this.#closeOthers('recording');
		this.#load('recording');
		this.recordingOpen = true;
	}

	openEmbeddedSubtitles(media: MediaMetadata): void {
		this.#closeOthers('embeddedSubtitles');
		this.#load('embeddedSubtitles');
		this.embeddedSubtitleMedia = media;
		this.embeddedSubtitlesOpen = true;
	}

	openFindClips(media: MediaMetadata): void {
		this.#closeOthers('findClips');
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

	/** Files import side by side, so each question waits for the answer to the one before it. */
	requestUnsupportedAudioDecision = (
		request: UnsupportedAudioImportRequest
	): Promise<'import' | 'cancel'> => {
		const answer = this.#unsupportedAudioTurn.then(() => {
			this.#load('unsupportedAudio');
			this.unsupportedAudioRequest = request;
			return new Promise<'import' | 'cancel'>((resolve) => {
				this.#unsupportedAudioResolve = resolve;
			});
		});
		this.#unsupportedAudioTurn = answer.then(() => undefined);
		return answer;
	};

	resolveUnsupportedAudioDecision(decision: 'import' | 'cancel'): void {
		const resolve = this.#unsupportedAudioResolve;
		this.#unsupportedAudioResolve = null;
		this.unsupportedAudioRequest = null;
		resolve?.(decision);
	}
}
