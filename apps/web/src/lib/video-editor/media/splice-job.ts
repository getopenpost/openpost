/** Finds out whether, and where, an export can keep its sources' coded pictures. */
import {
	parseAvcC,
	UNSPECIFIED_COLOUR,
	unsupportedEdit,
	unsupportedStream
} from '../export/avc/parameter-sets';
import { StreamJoiner, StreamJoinError } from '../export/avc/stream-joiner';
import {
	probeInstantSource,
	probeNonRefFlags,
	type ProbedVideoStream
} from '../export/instant-sources';
import type { RenderQuality } from '../export/render-bitrate';
import { isSdrBt709Limited } from '../export/item-safety';
import {
	isFullFrameClip,
	planSplices,
	type ExportPiece,
	type SpliceSource
} from '../export/splice-plan';
import { isAbortError } from '@openpost/editor-shared/abort';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project } from '../project/types';
import { isHdrColorKey } from './hdr-color-info';
import type { VideoSegmentSettings } from './render-segments';

/** The encoder's place among the joiner's inputs; the sources follow it. */
export const ENCODER_INPUT = 0;

/** Reference pixel rate (1080p at 30 fps) for scaling copied-source bitrate ceilings. */
const REFERENCE_PIXEL_RATE = 1920 * 1080 * 30;
/**
 * Copied pictures keep the source's size in bytes. Allow higher multiples of the preset bitrate
 * when skipping a full re-encode, scaled gently with resolution/frame-rate and hard-capped per
 * quality so exports stay under a sensible file size.
 */
const MAX_BITRATE_RATIO = {
	standard: 2.0,
	high: 2.5
} satisfies Record<Exclude<RenderQuality, 'draft'>, number>;
const MAX_ABSOLUTE_BITRATE = {
	standard: 30_000_000,
	high: 80_000_000
} satisfies Record<Exclude<RenderQuality, 'draft'>, number>;
/** Browsers take untagged video below this height for BT.601. The export is BT.709. */
export const MIN_UNTAGGED_HEIGHT = 720;
/** Probe disposable non-reference pictures when source frame rate exceeds timeline rate by this factor. */
const NON_REF_FPS_RATIO = 1.15;

/** Target output geometry, rate and bitrate used to scale copied-source bitrate ceilings. */
export interface SpliceBitrateTarget {
	width: number;
	height: number;
	fps: number;
	bitrate: number;
}

/** Maximum source bitrate (bits/s) that keeps coded pictures for these export settings. */
export function maxSpliceBitrate(settings: SpliceBitrateTarget, quality: RenderQuality): number {
	if (quality === 'draft') return 0;
	const pixelRate = Math.max(1, settings.width * settings.height * Math.max(1, settings.fps));
	const rateFactor = Math.max(1, Math.sqrt(pixelRate / REFERENCE_PIXEL_RATE));
	return Math.min(
		MAX_ABSOLUTE_BITRATE[quality],
		Math.round(settings.bitrate * MAX_BITRATE_RATIO[quality] * rateFactor)
	);
}

export interface SpliceJob {
	pieces: ExportPiece[];
	/** For VideoSegmentSettings.join. */
	join: Uint8Array[];
}

export interface SpliceJobInput {
	project: Project;
	media: readonly MediaMetadata[];
	settings: VideoSegmentSettings;
	quality: RenderQuality;
	totalFrames: number;
	/** The decoder description the export's encoder writes with these settings. */
	describeEncoder: () => Promise<Uint8Array | null>;
	signal?: AbortSignal;
}

/** Whether this browser can run the code that changes pictures. */
async function canSplice(): Promise<boolean> {
	try {
		// Loading the module already takes shared memory, which a browser may refuse.
		const { loadAvcKernel } = await import('../export/avc/kernel/kernel');
		await loadAvcKernel();
		return true;
	} catch {
		return false;
	}
}

function joins(descriptions: readonly Uint8Array[]): boolean {
	try {
		return new StreamJoiner(descriptions).inputs.length > 0;
	} catch (error) {
		if (error instanceof StreamJoinError) return false;
		throw error;
	}
}

/** The source's decoder description, when its pictures can be copied into this export. */
export function copyableDescription(
	video: ProbedVideoStream | null,
	settings: SpliceBitrateTarget,
	quality: RenderQuality = 'standard'
): Uint8Array | null {
	const ceiling = maxSpliceBitrate(settings, quality);
	if (
		!video ||
		video.codec !== 'avc' ||
		!video.description ||
		video.rotation !== 0 ||
		video.duration <= 0 ||
		isHdrColorKey(video.colorKey, video.codec) ||
		ceiling <= 0 ||
		(video.byteLength * 8) / video.duration > ceiling ||
		!joins([video.description])
	)
		return null;
	const parsed = parseAvcC(video.description);
	if (parsed.sps.some(({ colour }) => !isSdrBt709Limited(colour))) return null;
	const untagged = parsed.sps.some(
		({ colour }) => (colour?.matrix ?? UNSPECIFIED_COLOUR) === UNSPECIFIED_COLOUR
	);
	return untagged && settings.height < MIN_UNTAGGED_HEIGHT ? null : video.description;
}

/** Max pictures from the preceding IDR for WebCodecs-backed smart heads (covers 250-frame GOPs). */
export const WEBCODECS_SMART_HEAD_DISTANCE = 300;

export function isEditable(video: ProbedVideoStream, description: Uint8Array): boolean {
	if (video.closedCuts !== null) return false;
	const { sps, pps } = parseAvcC(description);
	return pps.every((set) => {
		const parent = sps.find(({ id }) => id === set.spsId);
		return parent !== undefined && unsupportedEdit(parent, set) === null;
	});
}

/** Whether the browser decodes pictures itself, which makes long mid-GOP cuts quick. */
export function hasVideoDecoder(): boolean {
	return typeof VideoDecoder !== 'undefined';
}

/** Whether mid-GOP cuts can decode an I/P ancestor chain into a fresh IDR (includes plain CABAC B-frame streams). */
export function isSmartHeadSupported(description: Uint8Array): boolean {
	const { sps, pps } = parseAvcC(description);
	return pps.every((set) => {
		const parent = sps.find(({ id }) => id === set.spsId);
		return (
			parent !== undefined &&
			unsupportedStream(parent, set) === null &&
			parent.pocType !== 1 &&
			set.cabac &&
			!set.constrainedIntraPred
		);
	});
}

/** The pieces of the export and how to join them, or null when all of it has to be rendered. */
export async function prepareSplices(input: SpliceJobInput): Promise<SpliceJob | null> {
	const { project, settings, totalFrames } = input;
	const { width, height, startFrame, burnSubtitles } = settings;
	if (
		settings.codec !== 'avc' ||
		settings.format === 'webm' ||
		// The smallest file is the point of a draft.
		input.quality === 'draft' ||
		width % 2 !== 0 ||
		height % 2 !== 0 ||
		width !== project.metadata.width ||
		height !== project.metadata.height
	)
		return null;
	const media = new Map(input.media.map((entry) => [entry.id, entry]));
	const wanted = new Set<string>();
	for (const item of project.timeline?.items ?? []) {
		const inRange =
			item.from < startFrame + totalFrames && item.from + item.durationInFrames > startFrame;
		if (inRange && item.mediaId && isFullFrameClip(item, media.get(item.mediaId), width, height))
			wanted.add(item.mediaId);
	}
	const copyable: Array<{
		mediaId: string;
		video: ProbedVideoStream;
		description: Uint8Array;
		nonRef: Uint8Array | null;
	}> = [];
	for (const mediaId of wanted) {
		try {
			const entry = media.get(mediaId)!;
			const { video } = await probeInstantSource(entry, input.signal);
			const description = copyableDescription(
				video,
				{ width, height, fps: project.metadata.fps, bitrate: settings.bitrate },
				input.quality
			);
			if (video && description) {
				let nonRef: Uint8Array | null = null;
				if (video.fps > project.metadata.fps * NON_REF_FPS_RATIO) {
					const parsed = parseAvcC(description);
					if (parsed.sps.every(({ pocType }) => pocType === 0)) {
						nonRef = await probeNonRefFlags(
							entry,
							video.trackIndex,
							parsed.lengthSize,
							input.signal
						);
					}
				}
				copyable.push({ mediaId, video, description, nonRef });
			}
		} catch (error) {
			if (isAbortError(error)) throw error;
			// A source that cannot be probed is left to the renderer, which reports what is wrong.
		}
	}
	if (copyable.length === 0) return null;
	// Check whether any stretch qualifies before loading WASM and probing the video encoder.
	const browserDecodes = hasVideoDecoder();
	const provisional = new Map<string, SpliceSource>();
	for (const [index, { mediaId, video, description, nonRef }] of copyable.entries()) {
		const canSmartHead = isSmartHeadSupported(description);
		provisional.set(mediaId, {
			input: index + 1,
			editable: isEditable(video, description),
			canSmartHead,
			maxSmartHeadDistance:
				canSmartHead && browserDecodes ? WEBCODECS_SMART_HEAD_DISTANCE : undefined,
			smartHeadAnyFrame: canSmartHead && browserDecodes,
			times: video.packetTimes,
			keyframes: video.keyframes,
			closedCuts: video.closedCuts,
			nonRef
		});
	}
	const provisionalPieces = planSplices({
		project,
		media,
		sources: provisional,
		startFrame,
		totalFrames,
		burnSubtitles
	});
	if (!provisionalPieces.some((piece) => piece.splice)) return null;
	const usedMedia = new Set<string>();
	for (const piece of provisionalPieces) {
		if (!piece.splice) continue;
		usedMedia.add(piece.splice.mediaId);
	}
	if (!(await canSplice())) return null;
	const needsEncoder = provisionalPieces.some((piece) => !piece.splice);
	const firstUsed = copyable.find(({ mediaId }) => usedMedia.has(mediaId));
	const encoder = needsEncoder ? await input.describeEncoder() : (firstUsed?.description ?? null);
	if (!encoder) return null;
	const join = [encoder];
	const sources = new Map<string, SpliceSource>();
	for (const { mediaId, video, description, nonRef } of copyable) {
		if (!usedMedia.has(mediaId) || !joins([...join, description])) continue;
		const canSmartHead = isSmartHeadSupported(description);
		sources.set(mediaId, {
			input: join.length,
			editable: isEditable(video, description),
			canSmartHead,
			maxSmartHeadDistance:
				canSmartHead && browserDecodes ? WEBCODECS_SMART_HEAD_DISTANCE : undefined,
			smartHeadAnyFrame: canSmartHead && browserDecodes,
			times: video.packetTimes,
			keyframes: video.keyframes,
			closedCuts: video.closedCuts,
			nonRef
		});
		join.push(description);
	}
	if (sources.size === 0) return null;
	const pieces = planSplices({
		project,
		media,
		sources,
		startFrame,
		totalFrames,
		burnSubtitles
	});
	if (!pieces.some((piece) => piece.splice)) return null;
	if (!needsEncoder && pieces.some((piece) => !piece.splice)) {
		const realEncoder = await input.describeEncoder();
		if (!realEncoder) return null;
		join[ENCODER_INPUT] = realEncoder;
		if (!joins(join)) return null;
	}
	return { pieces, join };
}

/** The stream every segment of the export belongs to. */
export function joinedDecoderConfig({ codec, description, sps }: StreamJoiner): VideoDecoderConfig {
	return {
		codec,
		codedWidth: sps.mbWidth * 16 - sps.crop.left - sps.crop.right,
		codedHeight: sps.mbHeight * 16 - sps.crop.top - sps.crop.bottom,
		description
	};
}
