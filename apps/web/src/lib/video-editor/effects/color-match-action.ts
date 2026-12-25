/**
 * Result-coded timeline actions for colour matching, auto colour balance, and
 * multicam angle matching.
 *
 * Samples several ungraded frames per source (grouping clips by source media so
 * 60 clips from 4 cameras compute 4 corrections), runs the shared linear-space
 * solver, and writes ordinary `gpu-color-wheels` Primaries adjustments in one
 * undoable transaction.
 */

import {
	ALL_FORMATS,
	EncodedPacketSink,
	Input,
	VideoSampleSink,
	type InputVideoTrack
} from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import { blockSource } from '../media/block-source';
import { mediaPool } from '../media/pool.svelte';
import { frameToSourceSeconds } from '../media/render-plan';
import { ResilientVideoFrameDecoder } from '../media/render-video-decoder';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import { findAngle } from '../multicam/angles';
import { cameraPieceAt, groupOf, piecesAreLocked } from '../multicam/multicam-actions';
import { editorSelection } from '../editor-selection.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { execute } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import {
	analyzeFramesLinear,
	computeAutoColor,
	computeColorMatch,
	type AutoColorAdjustment,
	type ColorWheelsAdjustment,
	type FramePixels
} from './color-match';
import { hasEnabledColorGrade } from './color-grade';
import { isColorGradeTargetEditable } from './color-targets';
import { getGpuEffectDefaultParams } from './gpu/registry';
import type { GpuEffect, ItemEffect } from './types';

const MAX_ANALYSIS_EDGE = 320;
const SAMPLES_PER_SOURCE = 5;
const SAMPLE_FRACTIONS = [0.12, 0.31, 0.5, 0.69, 0.88] as const;
const COLOR_WHEELS_ID = 'gpu-color-wheels';

export interface SourceMatchSummary {
	sourceKey: string;
	mediaId: string | null;
	itemIds: string[];
	framesSampled: number;
	adjustment: ColorWheelsAdjustment;
}

export interface SourceAutoSummary {
	sourceKey: string;
	mediaId: string | null;
	itemIds: string[];
	framesSampled: number;
	adjustment: AutoColorAdjustment;
}

export type ColorMatchActionResult =
	| {
			ok: true;
			referenceItemId: string;
			referenceFrame?: number;
			strength: number;
			itemIds: string[];
			groups: SourceMatchSummary[];
	  }
	| { ok: false; code: 'missing' | 'locked' | 'no-targets' | 'no-frames'; message: string };

/** The same, with the camera the others were matched to. */
export type CameraMatchActionResult =
	| (Extract<ColorMatchActionResult, { ok: true }> & { referenceName: string })
	| Extract<ColorMatchActionResult, { ok: false }>;

export type AutoColorActionResult =
	| {
			ok: true;
			strength: number;
			itemIds: string[];
			groups: SourceAutoSummary[];
	  }
	| { ok: false; code: 'missing' | 'locked' | 'no-targets' | 'no-frames'; message: string };

/** Pluggable frame sampler for tests and live preview fallbacks. */
export type ClipFrameSampler = (request: {
	items: readonly TimelineItem[];
	fps: number;
	exactFrame?: number;
	includeColorGrade?: boolean;
}) => Promise<FramePixels[]>;

/** Group clips by source media and stream index so one camera gets one correction. */
export function groupClipsBySource(items: readonly TimelineItem[]): Map<string, TimelineItem[]> {
	const groups = new Map<string, TimelineItem[]>();
	for (const item of items) {
		const key = item.mediaId
			? `media:${item.mediaId}:v${item.videoStreamIndex ?? 0}`
			: `item:${item.id}`;
		const list = groups.get(key);
		if (list) list.push(item);
		else groups.set(key, [item]);
	}
	return groups;
}

/** Pick up to `maxSamples` source timestamps spread across a group of clips. */
export function sampleTimestampsForClips(
	items: readonly TimelineItem[],
	fps: number,
	maxSamples = SAMPLES_PER_SOURCE
): number[] {
	if (items.length === 0) return [];
	const candidates: number[] = [];
	if (items.length === 1) {
		const item = items[0]!;
		const span = Math.max(1, item.durationInFrames - 1);
		for (const frac of SAMPLE_FRACTIONS.slice(0, maxSamples)) {
			const frame = item.from + Math.round(span * frac);
			candidates.push(frameToSourceSeconds(item, frame, fps));
		}
	} else {
		// Spread samples across clips from the same camera so different shots contribute.
		const sorted = [...items].sort((a, b) => a.from - b.from);
		const step = Math.max(1, sorted.length / maxSamples);
		for (let i = 0; i < maxSamples; i++) {
			const clip = sorted[Math.min(sorted.length - 1, Math.floor(i * step))]!;
			const midFrame = clip.from + Math.floor(clip.durationInFrames / 2);
			candidates.push(frameToSourceSeconds(clip, midFrame, fps));
		}
	}
	const unique = [...new Set(candidates.map((t) => Math.max(0, Math.round(t * 1000) / 1000)))];
	return unique.sort((a, b) => a - b);
}

/**
 * Decode and tone-map video frames from one media item. Unless `exact`, each time moves back to
 * the picture the file can start decoding at: the same shot, without decoding up to it.
 */
async function sampleVideoMediaFrames(
	media: MediaMetadata,
	times: readonly number[],
	exact: boolean,
	videoStreamIndex?: number
): Promise<FramePixels[]> {
	const blob = await resolveMediaBlob(media);
	const input = new Input({ formats: ALL_FORMATS, source: blockSource(blob) });
	let decoder: ResilientVideoFrameDecoder | null = null;
	try {
		const track =
			videoStreamIndex === undefined
				? await input.getPrimaryVideoTrack()
				: ((await input.getVideoTracks())[videoStreamIndex] ?? null);
		if (!track) return [];
		const scale = Math.min(
			1,
			MAX_ANALYSIS_EDGE / Math.max(1, track.displayWidth, track.displayHeight)
		);
		const width = Math.max(2, Math.round(track.displayWidth * scale));
		const height = Math.max(2, Math.round(track.displayHeight * scale));
		const sourceColorSpace = await track.getColorSpace().catch(() => null);
		const timestamps = exact ? times : await keyframesBefore(track, times);
		decoder = new ResilientVideoFrameDecoder(
			(hardwareAcceleration) => new VideoSampleSink(track, { hardwareAcceleration }),
			{
				width,
				height,
				sourceColorSpace,
				sourceCodec: track.codec ?? media.codec
			}
		);
		const canvas = new OffscreenCanvas(width, height);
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) return [];
		const frames: FramePixels[] = [];
		for (let i = 0; i < timestamps.length; i++) {
			const ts = timestamps[i]!;
			const upcoming = () => timestamps.slice(i + 1);
			const rendered = await decoder.getFrame(ts, upcoming, false);
			if (!rendered) continue;
			if (canvas.width !== rendered.width || canvas.height !== rendered.height) {
				canvas.width = rendered.width;
				canvas.height = rendered.height;
			}
			ctx.clearRect(0, 0, rendered.width, rendered.height);
			ctx.drawImage(rendered.source, 0, 0, rendered.width, rendered.height);
			frames.push(ctx.getImageData(0, 0, rendered.width, rendered.height));
		}
		return frames;
	} finally {
		decoder?.dispose();
		input.dispose();
	}
}

async function keyframesBefore(
	track: InputVideoTrack,
	times: readonly number[]
): Promise<number[]> {
	const packets = new EncodedPacketSink(track);
	const found = await Promise.all(
		times.map(async (time) => (await packets.getKeyPacket(time))?.timestamp ?? time)
	);
	return [...new Set(found)].sort((a, b) => a - b);
}

async function sampleImageMediaFrame(media: MediaMetadata): Promise<FramePixels[]> {
	const blob = await resolveMediaBlob(media);
	const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
	try {
		const scale = Math.min(1, MAX_ANALYSIS_EDGE / Math.max(1, bitmap.width, bitmap.height));
		const width = Math.max(2, Math.round(bitmap.width * scale));
		const height = Math.max(2, Math.round(bitmap.height * scale));
		const canvas = new OffscreenCanvas(width, height);
		const ctx = canvas.getContext('2d', { willReadFrequently: true });
		if (!ctx) return [];
		ctx.drawImage(bitmap, 0, 0, width, height);
		return [ctx.getImageData(0, 0, width, height)];
	} finally {
		bitmap.close();
	}
}

/** Render one clip through the real compositor (including any existing grade on a reference clip). */
async function sampleRenderedItemFrames(
	item: TimelineItem,
	fps: number,
	framesToRender: readonly number[],
	width: number,
	height: number
): Promise<FramePixels[]> {
	const { TimelineFrameRenderer } = await import('../media/render-export');
	const scale = Math.min(1, MAX_ANALYSIS_EDGE / Math.max(1, width, height));
	const outW = Math.max(2, Math.round(width * scale) & ~1);
	const outH = Math.max(2, Math.round(height * scale) & ~1);
	const syntheticTrack: TimelineTrack = {
		id: item.trackId,
		name: 'V1',
		kind: 'video',
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order: 0
	};
	const project: Project = {
		id: 'color-match-sample',
		name: 'color-match-sample',
		description: '',
		duration: Math.max(1, (item.from + item.durationInFrames) / Math.max(1, fps)),
		createdAt: 0,
		updatedAt: 0,
		metadata: { width, height, fps, backgroundColor: '#000000' },
		timeline: {
			items: [item],
			tracks: [syntheticTrack],
			transitions: [],
			compositions: sequenceStore.compositions
		}
	};
	const renderer = new TimelineFrameRenderer(project, {
		width: outW,
		height: outH,
		burnSubtitles: false
	});
	try {
		const ordered = [...new Set(framesToRender)].sort((a, b) => a - b);
		if (ordered.length > 0) renderer.expectUntil(ordered[ordered.length - 1]!);
		const results: FramePixels[] = [];
		const readCanvas = new OffscreenCanvas(outW, outH);
		const readCtx = readCanvas.getContext('2d', { willReadFrequently: true });
		if (!readCtx) return [];
		for (const frame of ordered) {
			const rendered = await renderer.render(frame);
			readCtx.clearRect(0, 0, outW, outH);
			readCtx.drawImage(rendered, 0, 0, outW, outH);
			results.push(readCtx.getImageData(0, 0, outW, outH));
		}
		return results;
	} finally {
		renderer.dispose();
	}
}

/** Default frame sampler backed by the media pool and real HDR-aware decoder. */
export async function defaultSampleClipFrames(request: {
	items: readonly TimelineItem[];
	fps: number;
	exactFrame?: number;
	includeColorGrade?: boolean;
}): Promise<FramePixels[]> {
	const first = request.items[0];
	if (!first) return [];

	// Reference clips that already have a grade are rendered through the compositor
	// so matching Camera B to a graded Camera A matches Camera A's finished look.
	if (request.includeColorGrade && hasEnabledColorGrade(first.effects)) {
		const frames =
			request.exactFrame !== undefined
				? [
						Math.max(
							first.from,
							Math.min(first.from + first.durationInFrames - 1, Math.round(request.exactFrame))
						)
					]
				: SAMPLE_FRACTIONS.map(
						(frac) => first.from + Math.round(Math.max(1, first.durationInFrames - 1) * frac)
					);
		return sampleRenderedItemFrames(
			first,
			request.fps,
			frames,
			sequenceStore.activeWidth,
			sequenceStore.activeHeight
		);
	}

	const media = first.mediaId ? mediaPool.get(first.mediaId) : undefined;
	if (first.type === 'video' && media) {
		const timestamps =
			request.exactFrame !== undefined
				? [
						frameToSourceSeconds(
							first,
							Math.max(
								first.from,
								Math.min(first.from + first.durationInFrames - 1, Math.round(request.exactFrame))
							),
							request.fps
						)
					]
				: sampleTimestampsForClips(request.items, request.fps);
		return sampleVideoMediaFrames(
			media,
			timestamps,
			request.exactFrame !== undefined,
			first.videoStreamIndex
		);
	}
	if (first.type === 'image' && media) {
		return sampleImageMediaFrame(media);
	}

	const frames =
		request.exactFrame !== undefined
			? [
					Math.max(
						first.from,
						Math.min(first.from + first.durationInFrames - 1, Math.round(request.exactFrame))
					)
				]
			: [first.from + Math.floor(first.durationInFrames / 2)];
	return sampleRenderedItemFrames(
		first,
		request.fps,
		frames,
		sequenceStore.activeWidth,
		sequenceStore.activeHeight
	);
}

/** Merge Primaries updates into an item's `gpu-color-wheels` effect without hiding them. */
export function applyWheelsAdjustmentToEffects(
	effects: readonly ItemEffect[] | undefined,
	params: Partial<ColorWheelsAdjustment>,
	createId: () => string = () => crypto.randomUUID()
): ItemEffect[] {
	const defaults = getGpuEffectDefaultParams(COLOR_WHEELS_ID);
	const cleanParams: Record<string, number> = {};
	for (const [key, value] of Object.entries(params)) {
		if (value !== undefined && Number.isFinite(value)) cleanParams[key] = value;
	}
	const list = effects ?? [];
	const existingIndex = list.findIndex(
		(effect) => effect.type === 'gpu' && effect.effectId === COLOR_WHEELS_ID
	);
	const existing = existingIndex >= 0 ? list[existingIndex] : undefined;
	if (existing?.type === 'gpu') {
		const updated: GpuEffect = {
			...existing,
			enabled: true,
			params: { ...defaults, ...existing.params, ...cleanParams }
		};
		return [...list.slice(0, existingIndex), updated, ...list.slice(existingIndex + 1)];
	}
	const created: GpuEffect = {
		id: createId(),
		type: 'gpu',
		effectId: COLOR_WHEELS_ID,
		enabled: true,
		params: { ...defaults, ...cleanParams }
	};
	return [...list, created];
}

/**
 * Match one or many clips to a reference clip (or a chosen frame of it).
 * Groups clips by source so 60 clips from 4 cameras compute 4 corrections and
 * commits every clip in one undo step.
 */
export async function matchClipsColor(options: {
	itemIds: readonly string[];
	referenceItemId: string;
	referenceFrame?: number;
	strength?: number;
	sampleFrames?: ClipFrameSampler;
}): Promise<ColorMatchActionResult> {
	const strength = Math.max(0, Math.min(1, options.strength ?? 1));
	const reference = timelineStore.itemById.get(options.referenceItemId);
	if (!reference || reference.type === 'audio') {
		return { ok: false, code: 'missing', message: 'Reference clip is missing or not visual.' };
	}

	const uniqueIds = [...new Set(options.itemIds)];
	const targets: TimelineItem[] = [];
	for (const id of uniqueIds) {
		if (id === reference.id) continue;
		const item = timelineStore.itemById.get(id);
		if (!item || item.type === 'audio') {
			return { ok: false, code: 'missing', message: `Clip ${id} is missing or not visual.` };
		}
		if (!isColorGradeTargetEditable(item, timelineStore.tracks)) {
			return { ok: false, code: 'locked', message: `Clip ${id} is on a locked track.` };
		}
		targets.push(item);
	}
	if (targets.length === 0) {
		return { ok: false, code: 'no-targets', message: 'Select at least one other visual clip.' };
	}

	const sampler = options.sampleFrames ?? defaultSampleClipFrames;
	const fps = timelineStore.fps;
	const refFrames = await sampler({
		items: [reference],
		fps,
		exactFrame: options.referenceFrame,
		includeColorGrade: true
	});
	const refStats = analyzeFramesLinear(refFrames);
	if (refStats.unclippedPixels === 0) {
		return { ok: false, code: 'no-frames', message: 'Could not sample the reference clip.' };
	}

	const grouped = groupClipsBySource(targets);
	const summaries: SourceMatchSummary[] = [];
	const itemUpdates: Array<{ id: string; patch: { effects: ItemEffect[] } }> = [];

	for (const [sourceKey, groupItems] of grouped) {
		const frames = await sampler({ items: groupItems, fps, includeColorGrade: false });
		const srcStats = analyzeFramesLinear(frames);
		if (srcStats.unclippedPixels === 0) continue;
		const adjustment = computeColorMatch(srcStats, refStats, { strength });
		summaries.push({
			sourceKey,
			mediaId: groupItems[0]?.mediaId ?? null,
			itemIds: groupItems.map((item) => item.id),
			framesSampled: frames.length,
			adjustment
		});
		for (const item of groupItems) {
			const live = timelineStore.itemById.get(item.id) ?? item;
			itemUpdates.push({
				id: item.id,
				patch: { effects: applyWheelsAdjustmentToEffects(live.effects, adjustment) }
			});
		}
	}

	if (itemUpdates.length === 0) {
		return { ok: false, code: 'no-frames', message: 'Could not sample any target clips.' };
	}

	execute(
		'MATCH_COLOR',
		() => {
			timelineStore._updateItems(itemUpdates);
			return true;
		},
		{ count: itemUpdates.length, referenceItemId: reference.id }
	);

	return {
		ok: true,
		referenceItemId: reference.id,
		referenceFrame: options.referenceFrame,
		strength,
		itemIds: itemUpdates.map((entry) => entry.id),
		groups: summaries
	};
}

/**
 * Auto exposure and white balance for one or many clips in linear working space.
 * Groups clips by source and applies all updates in one undo step.
 */
export async function autoBalanceClipsColor(options: {
	itemIds: readonly string[];
	exposure?: boolean;
	whiteBalance?: boolean;
	strength?: number;
	sampleFrames?: ClipFrameSampler;
}): Promise<AutoColorActionResult> {
	const strength = Math.max(0, Math.min(1, options.strength ?? 1));
	const doExposure = options.exposure ?? true;
	const doWhiteBalance = options.whiteBalance ?? true;
	const uniqueIds = [...new Set(options.itemIds)];
	const targets: TimelineItem[] = [];
	for (const id of uniqueIds) {
		const item = timelineStore.itemById.get(id);
		if (!item || item.type === 'audio') {
			return { ok: false, code: 'missing', message: `Clip ${id} is missing or not visual.` };
		}
		if (!isColorGradeTargetEditable(item, timelineStore.tracks)) {
			return { ok: false, code: 'locked', message: `Clip ${id} is on a locked track.` };
		}
		targets.push(item);
	}
	if (targets.length === 0) {
		return { ok: false, code: 'no-targets', message: 'Select at least one visual clip.' };
	}

	const sampler = options.sampleFrames ?? defaultSampleClipFrames;
	const fps = timelineStore.fps;
	const grouped = groupClipsBySource(targets);
	const summaries: SourceAutoSummary[] = [];
	const itemUpdates: Array<{ id: string; patch: { effects: ItemEffect[] } }> = [];

	for (const [sourceKey, groupItems] of grouped) {
		const frames = await sampler({ items: groupItems, fps, includeColorGrade: false });
		const stats = analyzeFramesLinear(frames);
		if (stats.unclippedPixels === 0) continue;
		const adjustment = computeAutoColor(stats, {
			exposure: doExposure,
			whiteBalance: doWhiteBalance,
			strength
		});
		summaries.push({
			sourceKey,
			mediaId: groupItems[0]?.mediaId ?? null,
			itemIds: groupItems.map((item) => item.id),
			framesSampled: frames.length,
			adjustment
		});
		for (const item of groupItems) {
			const live = timelineStore.itemById.get(item.id) ?? item;
			itemUpdates.push({
				id: item.id,
				patch: { effects: applyWheelsAdjustmentToEffects(live.effects, adjustment) }
			});
		}
	}

	if (itemUpdates.length === 0) {
		return { ok: false, code: 'no-frames', message: 'Could not sample the selected clips.' };
	}

	execute(
		'AUTO_COLOR',
		() => {
			timelineStore._updateItems(itemUpdates);
			return true;
		},
		{ count: itemUpdates.length }
	);

	return {
		ok: true,
		strength,
		itemIds: itemUpdates.map((entry) => entry.id),
		groups: summaries
	};
}

/**
 * Match every other camera angle of a multicam group (and all timeline pieces
 * already cut from them) to the active camera (or chosen reference angle) in
 * one undoable step.
 */
export async function matchCameraGroupColors(
	options: {
		itemId?: string;
		referenceAngle?: string | number;
		strength?: number;
		sampleFrames?: ClipFrameSampler;
	} = {}
): Promise<CameraMatchActionResult> {
	const strength = Math.max(0, Math.min(1, options.strength ?? 1));
	const anchor =
		(options.itemId ? timelineStore.itemById.get(options.itemId) : undefined) ??
		(editorSelection.itemId ? timelineStore.itemById.get(editorSelection.itemId) : undefined) ??
		cameraPieceAt(timelineStore.currentFrame);
	const group = groupOf(anchor);
	const composition = group ? sequenceStore.compositionById.get(group.id) : undefined;
	if (!anchor || !group || !composition) {
		return { ok: false, code: 'missing', message: 'No camera group at the playhead.' };
	}

	const pictureAngles = group.angles.filter((angle) => angle.picture && angle.windows.length > 0);
	const referenceAngle =
		options.referenceAngle !== undefined
			? findAngle(group, options.referenceAngle)
			: (pictureAngles.find((angle) => angle.id === anchor.multicam?.angleId) ?? pictureAngles[0]);
	if (!referenceAngle || !referenceAngle.picture || referenceAngle.windows.length === 0) {
		return { ok: false, code: 'missing', message: 'Reference camera angle has no picture.' };
	}

	const otherAngles = pictureAngles.filter((angle) => angle.id !== referenceAngle.id);
	if (otherAngles.length === 0) {
		return { ok: false, code: 'no-targets', message: 'Add another camera angle to match.' };
	}

	const cutPieces = timelineStore.items.filter(
		(item) =>
			item.type === 'video' &&
			item.multicam?.groupId === group.id &&
			item.multicam.angleId !== referenceAngle.id
	);
	if (piecesAreLocked(cutPieces)) {
		return { ok: false, code: 'locked', message: 'Camera group track is locked.' };
	}
	const otherAngleItems = otherAngles.flatMap((angle) =>
		angle.windows.map((window) => ({ angleId: angle.id, item: window.item }))
	);
	for (const { item } of otherAngleItems) {
		if (!isColorGradeTargetEditable(item, composition.tracks)) {
			return { ok: false, code: 'locked', message: `Angle ${item.label} is locked.` };
		}
	}

	const sampler = options.sampleFrames ?? defaultSampleClipFrames;
	// Prefer the active timeline piece when it shows the reference angle and already carries a grade.
	const refItems =
		anchor.type === 'video' &&
		anchor.multicam?.angleId === referenceAngle.id &&
		hasEnabledColorGrade(anchor.effects)
			? [anchor]
			: referenceAngle.windows.map((window) => window.item);
	const refFrames = await sampler({
		items: refItems,
		fps: composition.fps,
		includeColorGrade: true
	});
	const refStats = analyzeFramesLinear(refFrames);
	if (refStats.unclippedPixels === 0) {
		return { ok: false, code: 'no-frames', message: 'Could not sample the reference camera.' };
	}

	const grouped = groupClipsBySource(otherAngleItems.map((entry) => entry.item));
	const summaries: SourceMatchSummary[] = [];
	const adjustmentBySource = new Map<string, ColorWheelsAdjustment>();
	const adjustmentByAngle = new Map<string, ColorWheelsAdjustment>();
	const angleByItemId = new Map(otherAngleItems.map((entry) => [entry.item.id, entry.angleId]));

	for (const [sourceKey, groupItems] of grouped) {
		const frames = await sampler({
			items: groupItems,
			fps: composition.fps,
			includeColorGrade: false
		});
		const srcStats = analyzeFramesLinear(frames);
		if (srcStats.unclippedPixels === 0) continue;
		const adjustment = computeColorMatch(srcStats, refStats, { strength });
		adjustmentBySource.set(sourceKey, adjustment);
		for (const item of groupItems) {
			const angleId = angleByItemId.get(item.id);
			if (angleId && !adjustmentByAngle.has(angleId)) adjustmentByAngle.set(angleId, adjustment);
		}
		summaries.push({
			sourceKey,
			mediaId: groupItems[0]?.mediaId ?? null,
			itemIds: groupItems.map((item) => item.id),
			framesSampled: frames.length,
			adjustment
		});
	}

	if (summaries.length === 0) {
		return { ok: false, code: 'no-frames', message: 'Could not sample the other cameras.' };
	}

	const sourceKeyOf = (item: TimelineItem): string =>
		item.mediaId ? `media:${item.mediaId}:v${item.videoStreamIndex ?? 0}` : `item:${item.id}`;

	const compEffectsById = new Map<string, ItemEffect[]>();
	for (const { angleId, item } of otherAngleItems) {
		const adjustment = adjustmentBySource.get(sourceKeyOf(item)) ?? adjustmentByAngle.get(angleId);
		if (!adjustment) continue;
		compEffectsById.set(item.id, applyWheelsAdjustmentToEffects(item.effects, adjustment));
	}

	const pieceUpdates: Array<{ id: string; patch: { effects: ItemEffect[] } }> = [];
	for (const piece of cutPieces) {
		const live = timelineStore.itemById.get(piece.id) ?? piece;
		const adjustment =
			adjustmentBySource.get(sourceKeyOf(live)) ??
			(live.multicam?.angleId ? adjustmentByAngle.get(live.multicam.angleId) : undefined);
		if (!adjustment) continue;
		pieceUpdates.push({
			id: live.id,
			patch: { effects: applyWheelsAdjustmentToEffects(live.effects, adjustment) }
		});
	}

	execute(
		'MATCH_CAMERA_COLORS',
		() => {
			const current = sequenceStore.compositionById.get(group.id);
			if (!current) return false;
			sequenceStore.updateComposition(current.id, {
				items: current.items.map((item) => {
					const effects = compEffectsById.get(item.id);
					return effects ? { ...item, effects } : item;
				})
			});
			if (pieceUpdates.length > 0) {
				timelineStore._updateItems(pieceUpdates);
			}
			return true;
		},
		{
			groupId: group.id,
			referenceAngleId: referenceAngle.id,
			anglesMatched: otherAngles.length,
			piecesUpdated: pieceUpdates.length
		}
	);

	return {
		ok: true,
		referenceItemId: refItems[0]!.id,
		referenceName: referenceAngle.name,
		strength,
		itemIds: [...compEffectsById.keys(), ...pieceUpdates.map((entry) => entry.id)],
		groups: summaries
	};
}
