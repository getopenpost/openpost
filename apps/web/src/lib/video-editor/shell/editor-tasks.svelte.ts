/*
 * Long-running clip tasks started from the editor: freeze frames, scene
 * splits, transcription and AI captions. Each returns a command result; the
 * command presenter turns it into feedback.
 */
import type { ProjectAssetImporter } from '@openpost/editor-shared/media';
import type { TranscriptionSelection } from '@openpost/editor-shared/transcript';
import { m } from '$lib/paraglide/messages';
import { isAbortError, toUserMessage } from '../errors';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { canExtractEmbeddedSubtitles } from '../media/embedded-subtitle-service';
import { insertFreezeFrame } from '../media/insert-freeze-frame.svelte';
import { mediaPool } from '../media/pool.svelte';
import { editorSettings } from '../settings/editor-settings.svelte';
import { splitClipAtScenes } from '../timeline/actions/scene-split';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import { aiCaptionService } from '../transcript/ai-caption-service.svelte';
import { transcriptionService } from '../transcript/transcription-service.svelte';
import { commandFailure, type EditorCommandResult } from '../commands/types';
import type { EditorDialogs } from './editor-dialogs.svelte';

export interface EditorTaskEnvironment {
	readonly projectId: string;
	readonly importAsset: ProjectAssetImporter | undefined;
}

export class EditorTasks {
	freezingItemId = $state<string | null>(null);
	scanningScenes = $state(false);
	aiCaptionError = $state<string | null>(null);
	#sceneScan: AbortController | null = null;
	readonly env: EditorTaskEnvironment;
	readonly dialogs: EditorDialogs;

	constructor(env: EditorTaskEnvironment, dialogs: EditorDialogs) {
		this.env = env;
		this.dialogs = dialogs;
	}

	async freezeFrame(itemId: string): Promise<EditorCommandResult<{ itemId: string }>> {
		if (!this.env.projectId || this.freezingItemId)
			return commandFailure('busy', m.video_editor_command_reason_busy(), {
				silent: true
			});
		this.freezingItemId = itemId;
		try {
			const result = await insertFreezeFrame({
				projectId: this.env.projectId,
				itemId,
				playheadFrame: timelineStore.currentFrame,
				importAsset: this.env.importAsset
			});
			if (!result.ok) {
				const message =
					result.reason === 'locked-track'
						? m.video_editor_freeze_frame_locked()
						: result.reason === 'transition-overlap'
							? m.video_editor_freeze_frame_transition()
							: result.reason === 'source-changed'
								? m.video_editor_freeze_frame_changed()
								: m.video_editor_freeze_frame_select();
				return commandFailure(result.reason, message, { tone: 'info' });
			}
			editorSelection.selectItem(result.itemId);
			return {
				ok: true,
				itemId: result.itemId,
				changed: true,
				notice: m.video_editor_freeze_frame_added(),
				tone: 'success'
			};
		} catch (error) {
			return commandFailure('failed', toUserMessage(error, m.video_editor_freeze_frame_failed()));
		} finally {
			this.freezingItemId = null;
		}
	}

	async splitScenes(itemId: string): Promise<EditorCommandResult<{ cuts: number }>> {
		this.#sceneScan?.abort();
		const controller = new AbortController();
		this.#sceneScan = controller;
		this.scanningScenes = true;
		try {
			editorSession.pausePlayback();
			const result = await splitClipAtScenes({ itemId, signal: controller.signal });
			if (!result.ok) {
				if (result.code === 'no-scenes')
					return commandFailure('no-scenes', m.video_editor_scene_none(), {
						tone: 'info'
					});
				return commandFailure(result.code, result.code, { silent: true });
			}
			return {
				ok: true,
				cuts: result.cuts,
				changed: true,
				notice: m.video_editor_scene_done({ count: result.cuts }),
				tone: 'success'
			};
		} catch (error) {
			if (controller.signal.aborted || isAbortError(error))
				return commandFailure('aborted', 'aborted', { silent: true });
			return commandFailure('failed', toUserMessage(error, m.video_editor_scene_detect_failed()));
		} finally {
			if (this.#sceneScan === controller) {
				this.#sceneScan = null;
				this.scanningScenes = false;
			}
		}
	}

	cancelSceneScan(): void {
		this.#sceneScan?.abort();
	}

	async transcribe(
		itemId: string,
		selection: TranscriptionSelection
	): Promise<EditorCommandResult> {
		const item = timelineStore.itemById.get(itemId);
		const media = item?.mediaId ? mediaPool.get(item.mediaId) : undefined;
		if (!item || !media) return commandFailure('missing', 'missing', { silent: true });
		if (media.audioCodecSupported === false)
			return commandFailure('unsupported-audio', m.video_editor_unsupported_audio_title());
		try {
			await transcriptionService.enqueue(itemId, selection);
			return {
				ok: true,
				changed: true,
				notice: m.video_editor_transcribe_done(),
				tone: 'success'
			};
		} catch (error) {
			if (isAbortError(error)) return commandFailure('aborted', 'aborted', { silent: true });
			return commandFailure('failed', toUserMessage(error, m.video_editor_transcribe_failed()));
		}
	}

	/** Transcribes with the default model and language from editor settings. */
	transcribeWithDefaults(itemId: string): Promise<EditorCommandResult> {
		return this.transcribe(itemId, {
			model: editorSettings.defaultTranscriptionModel,
			language: editorSettings.defaultTranscriptionLanguage || undefined,
			quantization: editorSettings.defaultTranscriptionQuantization
		});
	}

	async aiCaptions(itemId: string): Promise<EditorCommandResult> {
		this.aiCaptionError = null;
		try {
			await aiCaptionService.enqueue(itemId);
			return {
				ok: true,
				changed: true,
				notice: m.video_editor_ai_captions_done(),
				tone: 'success'
			};
		} catch (error) {
			if (isAbortError(error)) return commandFailure('aborted', 'aborted', { silent: true });
			// The captions panel shows this next to its Generate action, so no toast.
			this.aiCaptionError = toUserMessage(error, m.video_editor_ai_captions_failed());
			return commandFailure('failed', this.aiCaptionError, { silent: true });
		}
	}

	/** Opens the embedded subtitle picker for an unlocked, forward media clip. */
	openEmbeddedSubtitles(itemId: string): EditorCommandResult {
		const item = timelineStore.itemById.get(itemId);
		const media = item?.mediaId ? mediaPool.get(item.mediaId) : undefined;
		if (
			!item ||
			!media ||
			item.isReversed === true ||
			isTrackEffectivelyLocked(item.trackId, timelineStore.tracks) ||
			!canExtractEmbeddedSubtitles(media)
		)
			return commandFailure('unavailable', m.video_editor_command_reason_unavailable(), {
				silent: true
			});
		this.dialogs.openEmbeddedSubtitles(media);
		return { ok: true };
	}

	dispose(): void {
		this.#sceneScan?.abort();
	}
}
