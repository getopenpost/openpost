/** Video bitrate for a rendered export: the quality preset, capped by what the sources carry. */

import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem } from '../project/types';

export type RenderQuality = 'draft' | 'standard' | 'high';

/** Ceilings per preset. A render never exceeds these. */
export const VIDEO_BITRATE_CEILINGS = {
	draft: 4_000_000,
	standard: 8_000_000,
	high: 16_000_000
} satisfies Record<RenderQuality, number>;

/** Multiples of the source bitrate each preset aims for, so a re-encode is not larger than its input. */
const SOURCE_FACTORS = { draft: 0.5, standard: 1, high: 1.5 } satisfies Record<
	RenderQuality,
	number
>;
const MIN_VIDEO_BITRATE = 1_000_000;
const AUDIO_ALLOWANCE = 128_000;

export interface RenderBitrateInput {
	quality: RenderQuality;
	width: number;
	height: number;
	startFrame: number;
	endFrame: number;
	items: readonly TimelineItem[];
	media: readonly MediaMetadata[];
}

/**
 * The preset ceiling, lowered to the largest per-pixel bitrate of the visible video sources
 * scaled to the output size. Timelines without video sources keep the preset.
 */
export function renderVideoBitrate(input: RenderBitrateInput): number {
	const ceiling = VIDEO_BITRATE_CEILINGS[input.quality];
	const byId = new Map(input.media.map((media) => [media.id, media]));
	let bitsPerPixel = 0;
	for (const item of input.items) {
		if (item.type !== 'video' || !item.mediaId || item.disabled) continue;
		if (item.from >= input.endFrame || item.from + item.durationInFrames <= input.startFrame)
			continue;
		const media = byId.get(item.mediaId);
		if (!media || media.bitrate <= 0 || media.width <= 0 || media.height <= 0) continue;
		const videoBitrate = Math.max(0, media.bitrate - (media.audioCodec ? AUDIO_ALLOWANCE : 0));
		bitsPerPixel = Math.max(bitsPerPixel, videoBitrate / (media.width * media.height));
	}
	if (bitsPerPixel === 0) return ceiling;
	const scaled = bitsPerPixel * input.width * input.height * SOURCE_FACTORS[input.quality];
	return Math.round(Math.min(ceiling, Math.max(MIN_VIDEO_BITRATE, scaled)));
}
