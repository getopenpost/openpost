/** Finds out whether, and where, an export can keep its sources' coded pictures. */
import {
	parseAvcC,
	UNSPECIFIED_COLOUR,
	unsupportedEdit,
	unsupportedStream
} from '../export/avc/parameter-sets';
import { StreamJoiner, StreamJoinError, type ScaledPpsSpec } from '../export/avc/stream-joiner';
import { probeInstantSource, type ProbedVideoStream } from '../export/instant-sources';
import type { RenderQuality } from '../export/render-bitrate';
import {
	isFullFrameClip,
	planSplices,
	type ExportPiece,
	type SpliceSource
} from '../export/splice-plan';
import { isAbortError } from '@openpost/editor-shared/abort';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project } from '../project/types';
import type { VideoSegmentSettings } from './render-segments';

/** The encoder's place among the joiner's inputs; the sources follow it. */
export const ENCODER_INPUT = 0;

/**
 * Copied pictures keep the source's size in bytes. A source may use half as much again as the
 * encoder would, so an export is never much larger than the chosen quality promises.
 */
const MAX_BITRATE_RATIO = 1.5;
/** Browsers take untagged video below this height for BT.601. The export is BT.709. */
const MIN_UNTAGGED_HEIGHT = 720;

export interface SpliceJob {
	pieces: ExportPiece[];
	/** For VideoSegmentSettings.join. */
	join: Uint8Array[];
	/** For VideoSegmentSettings.scaledPps. */
	scaledPps?: ScaledPpsSpec[];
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

function joins(descriptions: readonly Uint8Array[], scaledPps?: readonly ScaledPpsSpec[]): boolean {
	try {
		return new StreamJoiner(descriptions, scaledPps).inputs.length > 0;
	} catch (error) {
		if (error instanceof StreamJoinError) return false;
		throw error;
	}
}

/** The source's decoder description, when its pictures can be copied into this export. */
function copyableDescription(
	video: ProbedVideoStream | null,
	settings: VideoSegmentSettings
): Uint8Array | null {
	if (
		!video ||
		video.codec !== 'avc' ||
		!video.description ||
		video.rotation !== 0 ||
		video.duration <= 0 ||
		(video.byteLength * 8) / video.duration > settings.bitrate * MAX_BITRATE_RATIO ||
		!joins([video.description])
	)
		return null;
	const untagged = parseAvcC(video.description).sps.some(
		({ colour }) => (colour?.matrix ?? UNSPECIFIED_COLOUR) === UNSPECIFIED_COLOUR
	);
	return untagged && settings.height < MIN_UNTAGGED_HEIGHT ? null : video.description;
}

function isEditable(video: ProbedVideoStream, description: Uint8Array): boolean {
	if (video.closedCuts !== null) return false;
	const { sps, pps } = parseAvcC(description);
	return pps.every((set) => {
		const parent = sps.find(({ id }) => id === set.spsId);
		return parent !== undefined && unsupportedEdit(parent, set) === null;
	});
}

function isAffineEditable(description: Uint8Array): boolean {
	const { sps, pps } = parseAvcC(description);
	return pps.every((set) => {
		const parent = sps.find(({ id }) => id === set.spsId);
		return (
			parent !== undefined &&
			unsupportedStream(parent, set) === null &&
			set.cabac &&
			!set.constrainedIntraPred &&
			!set.scalingWeights
		);
	});
}

function collectScaledPps(pieces: readonly ExportPiece[]): ScaledPpsSpec[] {
	const seen = new Set<string>();
	const specs: ScaledPpsSpec[] = [];
	for (const piece of pieces) {
		const color = piece.splice?.color;
		if (!piece.splice || color?.mode !== 'affine-fast' || !color.affine) continue;
		const { y, u, v } = color.affine.scaling;
		const key = `${piece.splice.input}:${y},${u},${v}`;
		if (seen.has(key)) continue;
		seen.add(key);
		specs.push({ input: piece.splice.input, scaling: { y, u, v } });
	}
	return specs;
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
	const copyable: Array<{ mediaId: string; video: ProbedVideoStream; description: Uint8Array }> =
		[];
	for (const mediaId of wanted) {
		try {
			const { video } = await probeInstantSource(media.get(mediaId)!, input.signal);
			const description = copyableDescription(video, settings);
			if (video && description) copyable.push({ mediaId, video, description });
		} catch (error) {
			if (isAbortError(error)) throw error;
			// A source that cannot be probed is left to the renderer, which reports what is wrong.
		}
	}
	if (copyable.length === 0) return null;
	// Check whether any stretch qualifies before loading WASM and probing the video encoder.
	const provisional = new Map<string, SpliceSource>();
	for (const [index, { mediaId, video, description }] of copyable.entries()) {
		provisional.set(mediaId, {
			input: index + 1,
			editable: isEditable(video, description),
			affineEditable: isAffineEditable(description),
			times: video.packetTimes,
			keyframes: video.keyframes,
			closedCuts: video.closedCuts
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
		if (piece.splice.fade?.incoming) usedMedia.add(piece.splice.fade.incoming.mediaId);
	}
	if (!(await canSplice())) return null;
	const needsEncoder = provisionalPieces.some((piece) => !piece.splice);
	const firstUsed = copyable.find(({ mediaId }) => usedMedia.has(mediaId));
	const encoder = needsEncoder ? await input.describeEncoder() : (firstUsed?.description ?? null);
	if (!encoder) return null;
	const join = [encoder];
	const sources = new Map<string, SpliceSource>();
	for (const { mediaId, video, description } of copyable) {
		if (!usedMedia.has(mediaId) || !joins([...join, description])) continue;
		sources.set(mediaId, {
			input: join.length,
			editable: isEditable(video, description),
			affineEditable: isAffineEditable(description),
			times: video.packetTimes,
			keyframes: video.keyframes,
			closedCuts: video.closedCuts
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
	const scaledPps = collectScaledPps(pieces);
	if (scaledPps.length > 0 && !joins(join, scaledPps)) return null;
	return { pieces, join, ...(scaledPps.length > 0 ? { scaledPps } : {}) };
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
