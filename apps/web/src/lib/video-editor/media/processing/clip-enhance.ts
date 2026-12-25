/**
 * Clip context menu > Enhance. Each entry runs an existing action or media job on the clicked
 * clips; Upscale and Smooth motion render enhanced copies into Media and move each clip onto them.
 */
import type { MediaMetadata, ProjectAssetImporter } from '@openpost/editor-shared/media';
import { m } from '#lib/paraglide/messages.js';
import type { TimelineItem } from '../../project/types';
import { isAbortError, toUserMessage, UserFacingError } from '#lib/errors.ts';
import { mediaPool } from '../pool.svelte';
import { mediaTaskId, mediaTasks } from '../media-tasks.svelte';
import { timelineStore } from '../../timeline/stores/timeline-store.svelte';
import { replaceClipWithEnhancedMedia } from '../../timeline/actions/replace-clip-media';
import { isTrackEffectivelyLocked } from '../../timeline/utils/track-groups';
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

export type ClipEnhanceItemOutcome =
	| { itemId: string; status: 'updated'; mediaId: string; fileName: string }
	| { itemId: string; status: 'skipped'; reason: string }
	| { itemId: string; status: 'failed'; reason: string }
	| { itemId: string; status: 'cancelled'; reason: string };

export interface ClipEnhanceResult {
	notice: string;
	changed: boolean;
	cancelled: boolean;
	updated: string[];
	results: ClipEnhanceItemOutcome[];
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
	signal?: AbortSignal;
}

let batchTaskCounter = 0;

/** Why a clip cannot be upscaled or smoothed, or null when it can. */
function skipReason(
	action: 'upscale' | 'smooth-motion',
	found: ClipWithMedia | null
): string | null {
	if (!found) return 'Clip not found.';
	if (found.item.type !== 'video') return 'Not a video clip.';
	if (!found.media) return 'The source video is missing.';
	if (isTrackEffectivelyLocked(found.item.trackId, timelineStore.tracks))
		return 'The track is locked.';
	if (action === 'upscale' && !upscaleService.canUpscaleMedia(found.media))
		return 'Too large to upscale in the browser.';
	if (action === 'smooth-motion' && !frameInterpolationService.canInterpolateMedia(found.media))
		return 'The source frame rate is unknown.';
	return null;
}

/**
 * Run an Enhance entry other than Split at scene changes, which keeps its own review flow.
 * Upscale and Smooth motion process every id in `itemIds` inside one cancellable task with
 * progress and report per-clip outcomes.
 */
export async function runClipEnhance(
	action: Exclude<ClipEnhanceAction, 'split-scenes'>,
	itemIds: readonly string[],
	context: ClipEnhanceContext
): Promise<ClipEnhanceResult> {
	const uniqueIds = [...new Set(itemIds)];
	if (action === 'clean-voice' || action === 'remove-noise') {
		const count = applyVoiceTreatment(
			uniqueIds,
			action === 'clean-voice' ? 'clean-voice' : 'noise-reduction'
		);
		return {
			notice:
				count > 0
					? m.video_editor_enhance_voice_done({ count })
					: m.video_editor_enhance_voice_none(),
			changed: count > 0,
			cancelled: false,
			updated: [],
			results: []
		};
	}

	if (uniqueIds.length === 0) {
		throw new UserFacingError(m.video_editor_transcribe_select_media());
	}

	const service = action === 'upscale' ? upscaleService : frameInterpolationService;
	let cancelled = context.signal?.aborted ?? false;
	let activeMediaId: string | null = null;
	const cancelActive = () => {
		cancelled = true;
		if (activeMediaId) service.cancel(activeMediaId);
	};

	const generatedByMedia = new Map<string, MediaMetadata>();
	const generate = async (media: MediaMetadata): Promise<MediaMetadata> => {
		const existing = generatedByMedia.get(media.id);
		if (existing) return existing;
		activeMediaId = media.id;
		try {
			const generated =
				action === 'upscale'
					? await upscaleService.generate(media, context.projectId, context.importAsset)
					: await frameInterpolationService.generate(
							media,
							context.projectId,
							smoothMotionFactor(media),
							context.importAsset
						);
			generatedByMedia.set(media.id, generated);
			return generated;
		} finally {
			activeMediaId = null;
		}
	};

	const enhance = async (itemId: string): Promise<ClipEnhanceItemOutcome> => {
		if (cancelled) return { itemId, status: 'cancelled', reason: 'Cancelled before it started.' };
		const found = clipMedia(itemId);
		const skipped = skipReason(action, found);
		if (skipped !== null) return { itemId, status: 'skipped', reason: skipped };
		try {
			const generated = await generate(found!.media!);
			if (cancelled) return { itemId, status: 'cancelled', reason: 'Cancelled.' };
			return replaceClipWithEnhancedMedia(itemId, generated)
				? { itemId, status: 'updated', mediaId: generated.id, fileName: generated.fileName }
				: {
						itemId,
						status: 'failed',
						reason: 'The clip changed or its track was locked before the copy was ready.'
					};
		} catch (error) {
			if (cancelled || isAbortError(error)) {
				cancelled = true;
				return { itemId, status: 'cancelled', reason: 'Cancelled.' };
			}
			return {
				itemId,
				status: 'failed',
				reason: toUserMessage(error, m.video_editor_enhance_failed())
			};
		}
	};

	// Each render already shows its own task. Several clips add one for the whole batch.
	const total = uniqueIds.length;
	const actionLabel =
		action === 'upscale'
			? m.video_editor_enhance_upscale()
			: m.video_editor_enhance_smooth_motion();
	const kind = action === 'upscale' ? 'upscale' : 'frame-interpolation';
	const taskId = mediaTaskId(kind, `batch-${++batchTaskCounter}`);
	const revision =
		total > 1
			? mediaTasks.start({
					id: taskId,
					kind,
					label: actionLabel,
					stage: 'running',
					progress: 0,
					completed: 0,
					total,
					onCancel: cancelActive
				})
			: null;

	const results: ClipEnhanceItemOutcome[] = [];
	context.signal?.addEventListener('abort', cancelActive, { once: true });
	try {
		for (const itemId of uniqueIds) {
			results.push(await enhance(itemId));
			if (revision !== null) {
				const completed = results.length;
				mediaTasks.update(taskId, { completed, total, progress: completed / total }, revision);
			}
		}
	} finally {
		context.signal?.removeEventListener('abort', cancelActive);
		if (revision !== null) mediaTasks.finish(taskId, revision);
	}

	const done = results.filter((entry) => entry.status === 'updated');
	const failed = results.find((entry) => entry.status === 'failed');
	let notice = failed?.reason ?? m.video_editor_enhance_failed();
	if (done.length > 0) {
		notice =
			total === 1
				? m.video_editor_duplicate_done({ name: done[0]!.fileName })
				: m.video_editor_enhance_batch_done({ action: actionLabel, done: done.length, total });
	}

	return {
		notice,
		changed: done.length > 0,
		cancelled,
		updated: done.map((entry) => entry.itemId),
		results
	};
}
