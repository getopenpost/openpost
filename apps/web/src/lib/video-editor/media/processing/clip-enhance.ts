/**
 * Clip context menu > Enhance. Each entry runs an existing action or media job on the clicked
 * clip; Upscale and Smooth motion render an enhanced copy into Media and move the clip onto it.
 */
import type { MediaMetadata, ProjectAssetImporter } from '@openpost/editor-shared/media';
import { m } from '#lib/paraglide/messages.js';
import type { TimelineItem } from '../../project/types';
import { UserFacingError } from '#lib/errors.ts';
import { mediaPool } from '../pool.svelte';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
import { replaceClipWithEnhancedMedia } from '../../timeline/actions/replace-clip-media';
import { applyVoiceTreatment } from '../../transcript/recording-cleanup';
import { upscaleService } from './upscale/upscale-service.svelte';
import { frameInterpolationService } from './interpolation/frame-interpolation-service.svelte';
import {
	SUPPORTED_INTERPOLATION_FACTORS,
	type InterpolationFactor
} from './interpolation/interpolation-factor';

export type ClipEnhanceAction =
	| 'clean-voice'
	| 'remove-noise'
	| 'split-scenes'
	| 'upscale'
	| 'smooth-motion';

export interface ClipEnhanceAvailability {
	voice: boolean;
	video: boolean;
	upscale: boolean;
	smoothMotion: boolean;
	/** A render of this clip's media is already running. */
	busy: boolean;
}

interface ClipWithMedia {
	item: TimelineItem;
	media: MediaMetadata | undefined;
}

function clipMedia(itemId: string): ClipWithMedia | null {
	const item = timelineStore.itemById.get(itemId);
	if (!item) return null;
	return { item, media: item.mediaId ? mediaPool.get(item.mediaId) : undefined };
}

export function clipEnhanceAvailability(itemId: string): ClipEnhanceAvailability {
	const found = clipMedia(itemId);
	const media = found?.media;
	const isVideo = found?.item.type === 'video' && media !== undefined;
	return {
		voice:
			(found?.item.type === 'video' || found?.item.type === 'audio') && media?.hasAudio !== false,
		video: isVideo,
		upscale: isVideo && upscaleService.canUpscaleMedia(media!),
		smoothMotion: isVideo && frameInterpolationService.canInterpolateMedia(media!),
		busy: Boolean(
			media &&
			(upscaleService.isGenerating(media.id) || frameInterpolationService.isGenerating(media.id))
		)
	};
}

/** Enough new frames to reach the sequence rate, and at least double for slow motion. */
function smoothMotionFactor(media: MediaMetadata): InterpolationFactor {
	const wanted = Math.max(2, Math.ceil(timelineStore.fps / Math.max(1, media.fps)));
	return SUPPORTED_INTERPOLATION_FACTORS.find((factor) => factor >= wanted) ?? 8;
}

export interface ClipEnhanceContext {
	projectId: string;
	importAsset?: ProjectAssetImporter;
}

/**
 * Run an Enhance entry other than Split at scene changes, which keeps its own review flow.
 * Returns the completion message for the toast.
 */
export async function runClipEnhance(
	action: Exclude<ClipEnhanceAction, 'split-scenes'>,
	itemIds: readonly string[],
	context: ClipEnhanceContext
): Promise<string> {
	if (action === 'clean-voice' || action === 'remove-noise') {
		const count = applyVoiceTreatment(
			itemIds,
			action === 'clean-voice' ? 'clean-voice' : 'noise-reduction'
		);
		return count > 0
			? m.video_editor_enhance_voice_done({ count })
			: m.video_editor_enhance_voice_none();
	}
	const itemId = itemIds[0];
	const found = itemId ? clipMedia(itemId) : null;
	if (!found?.media || found.item.type !== 'video')
		throw new UserFacingError(m.video_editor_transcribe_select_media());
	const generated =
		action === 'upscale'
			? await upscaleService.generate(found.media, context.projectId, context.importAsset)
			: await frameInterpolationService.generate(
					found.media,
					context.projectId,
					smoothMotionFactor(found.media),
					context.importAsset
				);
	replaceClipWithEnhancedMedia(found.item.id, generated);
	return action === 'upscale'
		? m.video_editor_media_upscale_done({ name: generated.fileName })
		: m.video_editor_media_interpolate_done({ name: generated.fileName });
}
