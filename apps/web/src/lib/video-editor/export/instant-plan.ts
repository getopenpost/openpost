/**
 * Instant export planner: decides whether an export range can copy encoded
 * packets instead of rendering, and says exactly why not.
 *
 * Pure over a project snapshot, media metadata, probed source streams and the
 * export settings. The export dialog, the render queue, the renderer and the
 * agent tools all execute the plan this returns, so they cannot disagree.
 * Rules: docs/specs/video-editor-overhaul.md, "Instant export".
 */

import type { AudioCodec, Rotation, VideoCodec } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { Project, TimelineItem, TimelineTrack } from '../project/types';
import { effectiveMediaTracks } from '../timeline/utils/track-groups';
import {
	appendResolvedAudioEqSources,
	getAudioEqSettings,
	isAudioEqStageActive
} from '../audio/audio-eq';
import { getAudioPitchShiftSemitones, isAudioPitchShiftActive } from '../audio/audio-pitch';
import { getAudioEffects, hasActiveAudioEffects } from '../audio/audio-effects';
import type { AudioEqSettings } from '../audio/types';
import { isHdrColorKey } from '../media/hdr-color-info';
import { projectOutputDurationFrames } from '../media/render-plan';
import { hasUnknownItemFields } from './item-safety';
import {
	audioContainerCodec,
	containerSupportsAudioCodec,
	containerSupportsVideoCodec,
	defaultAudioCodecFor,
	defaultVideoCodecFor,
	isVideoContainer,
	type AudioContainer,
	type ExportContainer,
	type VideoContainer
} from './container-formats';

/** One probed video stream. Times are mediabunny presentation seconds. */
export interface InstantVideoStream {
	trackIndex: number;
	codec: VideoCodec;
	codedWidth: number;
	codedHeight: number;
	rotation: Rotation;
	fps: number;
	/** Serialized color tags; equal strings mean equal tags. */
	colorKey: string;
	/** Codec string plus decoder description bytes (avcC, hvcC, av1C, vpcC). */
	configKey: string;
	keyframes: number[];
	/**
	 * Sorted cut points where the frames before the cut form a decode-order prefix.
	 * `null` when frames are stored in presentation order, so every frame boundary qualifies.
	 */
	closedCuts: number[] | null;
	duration: number;
}

export interface InstantAudioStream {
	trackIndex: number;
	codec: AudioCodec;
	sampleRate: number;
	channels: number;
	configKey: string;
	/** Seconds per encoded packet, the granularity of a copied audio cut. */
	packetDuration: number;
}

/** Stream facts the planner needs beyond media metadata, probed once per source. */
export interface InstantSourceInfo {
	mediaId: string;
	duration: number;
	video: InstantVideoStream | null;
	audio: InstantAudioStream | null;
}

export type InstantPlanKind = 'instant' | 'instant-video' | 'render';

export type InstantBlockerCode =
	| 'format'
	| 'empty-range'
	| 'no-video'
	| 'no-audio'
	| 'missing-media'
	| 'source-unread'
	| 'overlay'
	| 'multiple-tracks'
	| 'gap'
	| 'edited-video'
	| 'transition'
	| 'frame-rate'
	| 'canvas-size'
	| 'output-size'
	| 'video-codec'
	| 'container'
	| 'source-mismatch'
	| 'hdr-source'
	| 'keyframe'
	| 'out-point'
	| 'captions-burn'
	| 'captions-embed'
	| 'other-audio'
	| 'edited-audio'
	| 'muted-clip'
	| 'master-audio'
	| 'audio-mismatch'
	| 'audio-container'
	| 'audio-codec';

export type SourceMismatchDetail =
	| 'codec'
	| 'size'
	| 'frame-rate'
	| 'rotation'
	| 'color'
	| 'decoder-config';

export interface SnapOption {
	/** Source time the cut moves to. */
	sourceSeconds: number;
	/** Signed timeline frames the clip edge moves by; negative moves it earlier in the source. */
	deltaFrames: number;
	deltaSeconds: number;
}

export type InstantFix =
	| {
			kind: 'snap-cut';
			itemId: string;
			edge: 'start' | 'end';
			previous?: SnapOption;
			next?: SnapOption;
	  }
	| { kind: 'close-gap'; frame: number; durationInFrames: number }
	| { kind: 'use-source-size'; width: number; height: number }
	| { kind: 'set-canvas-size'; width: number; height: number }
	| { kind: 'use-source-codec'; codec: VideoCodec }
	| { kind: 'use-container'; format: VideoContainer }
	| { kind: 'use-sidecar-captions' }
	| { kind: 'show-on-timeline'; itemIds: string[] };

export interface InstantBlocker {
	code: InstantBlockerCode;
	itemIds: string[];
	/** Timeline frame where the problem starts, for "Show on timeline". */
	frame?: number;
	detail?: SourceMismatchDetail;
	fix?: InstantFix;
}

/** One packet range copied from one source, in output order. */
export interface InstantPart {
	itemIds: string[];
	mediaId: string;
	sourceStart: number;
	sourceEnd: number;
	outputStart: number;
	/** Seconds copied before the authored cut because "Fast cuts" snapped it to a keyframe. */
	leadIn?: number;
	/** Seconds copied after the authored out-point to reach a decodable cut. */
	leadOut?: number;
}

export interface InstantAudioPlan {
	/** `copy` packets from the parts, `encode` the timeline mix, or `none` for no audio track. */
	mode: 'copy' | 'encode' | 'none';
	codec?: AudioCodec;
	/** Why audio is encoded while video is copied. */
	reasons: InstantBlocker[];
}

export interface InstantPlan {
	kind: InstantPlanKind;
	format: ExportContainer;
	parts: InstantPart[];
	audioPlan: InstantAudioPlan;
	blockers: InstantBlocker[];
	startFrame: number;
	endFrame: number;
	/** Output seconds, including any fast-cut lead-in. */
	durationSeconds: number;
	videoCodec?: VideoCodec;
	frameRate: number;
	rotation: Rotation;
	subtitleMode: 'none' | 'sidecar' | 'embedded';
	/** Seconds of video the export re-encodes: 0 on the instant paths. */
	reencodedSeconds: number;
	estimatedBytes: number;
}

export type InstantPlanFormat =
	| VideoContainer
	| 'mp3'
	| 'aac'
	| 'wav'
	| 'png-sequence'
	| 'jpeg-sequence'
	| 'webp-sequence';

export interface InstantPlanSettings {
	format: InstantPlanFormat;
	codec?: VideoCodec;
	width?: number;
	height?: number;
	range?: { startFrame: number; endFrame: number };
	subtitleMode?: 'none' | 'burn' | 'sidecar' | 'embedded';
	/** `fast` copies from the previous keyframe instead of requiring a keyframe cut. */
	cuts?: 'exact' | 'fast';
}

export interface InstantPlanInput {
	project: Project;
	media: readonly MediaMetadata[];
	sources: ReadonlyMap<string, InstantSourceInfo>;
	settings: InstantPlanSettings;
}

const VISUAL_TRACK_KINDS = new Set<TimelineItem['type']>([
	'video',
	'image',
	'lottie',
	'text',
	'shape',
	'adjustment',
	'composition',
	'background'
]);

const closeTo = (left: number, right: number, tolerance = 0.001): boolean =>
	Math.abs(left - right) <= tolerance;

function frameTolerance(fps: number): number {
	return Math.max(0.001, 0.5 / Math.max(1, fps));
}

function overlaps(item: TimelineItem, startFrame: number, endFrame: number): boolean {
	return item.from < endFrame && startFrame < item.from + item.durationInFrames;
}

interface TrackContext {
	byId: Map<string, TimelineTrack>;
	active: Set<string>;
}

function trackContext(tracks: readonly TimelineTrack[]): TrackContext {
	const resolved = effectiveMediaTracks(tracks);
	const solo = resolved.filter((track) => track.solo);
	return {
		byId: new Map(resolved.map((track) => [track.id, track])),
		active: new Set((solo.length > 0 ? solo : resolved).map((track) => track.id))
	};
}

function isVisible(item: TimelineItem, tracks: TrackContext): boolean {
	const track = tracks.byId.get(item.trackId);
	return Boolean(track && tracks.active.has(track.id) && track.visible !== false);
}

function isAudibleTrack(track: TimelineTrack | undefined, tracks: TrackContext): boolean {
	return Boolean(track && tracks.active.has(track.id) && !track.muted && track.visible !== false);
}

function neutralCrop(item: TimelineItem): boolean {
	return (
		!item.crop ||
		[item.crop.top, item.crop.right, item.crop.bottom, item.crop.left].every(
			(value) => value === undefined || closeTo(value, 0)
		)
	);
}

function neutralTransform(item: TimelineItem, media: MediaMetadata): boolean {
	const transform = item.transform;
	if (!transform) return true;
	const width = transform.width ?? media.width;
	const height = transform.height ?? media.height;
	return (
		closeTo(transform.x ?? 0, 0) &&
		closeTo(transform.y ?? 0, 0) &&
		closeTo(width, media.width) &&
		closeTo(height, media.height) &&
		closeTo(transform.anchorX ?? width / 2, width / 2) &&
		closeTo(transform.anchorY ?? height / 2, height / 2) &&
		closeTo(transform.rotation ?? 0, 0) &&
		!transform.flipHorizontal &&
		!transform.flipVertical &&
		closeTo(transform.scaleX ?? 1, 1) &&
		closeTo(transform.scaleY ?? 1, 1) &&
		closeTo(transform.opacity ?? 1, 1) &&
		closeTo(transform.cornerRadius ?? 0, 0)
	);
}

function untimed(item: TimelineItem): boolean {
	return (
		closeTo(item.speed ?? 1, 1) &&
		(item.speedRamp?.length ?? 0) === 0 &&
		!item.isReversed &&
		!item.keyframes &&
		!item.vectorKeyframes &&
		!item.motionLayers?.length
	);
}

/** The clip shows its source as recorded: nothing moves, times, fades or colours it. */
export function unmodifiedVideo(item: TimelineItem, media: MediaMetadata): boolean {
	return (
		!hasUnknownItemFields(item) &&
		untimed(item) &&
		item.videoStreamIndex === undefined &&
		neutralTransform(item, media) &&
		!item.clipShadow &&
		!item.callout &&
		!item.stabilization?.enabled &&
		!item.hideAreas?.some((area) => area.enabled !== false) &&
		!(
			item.demo?.role === 'camera' ||
			(item.demo?.role === 'screen' &&
				(item.demo.focus?.length ||
					item.demo.framing === 'follow-focus' ||
					item.demo.framing === 'cover' ||
					(item.demo.cursor && item.demo.cursor.mode !== 'hidden')))
		) &&
		neutralCrop(item) &&
		!item.cornerPin &&
		!item.transformParent &&
		closeTo(item.fadeIn ?? 0, 0) &&
		closeTo(item.fadeOut ?? 0, 0) &&
		(item.blendMode === undefined || item.blendMode === 'normal') &&
		!item.effects?.some((effect) => effect.enabled) &&
		!item.textMotion
	);
}

function isEqActive(settings: AudioEqSettings | null | undefined): boolean {
	return (
		settings !== undefined &&
		settings !== null &&
		appendResolvedAudioEqSources(undefined, settings).some(isAudioEqStageActive)
	);
}

function unmodifiedAudio(item: TimelineItem, track: TimelineTrack): boolean {
	return (
		untimed(item) &&
		// Sources are probed on their primary stream; another stream is re-encoded from the mix.
		item.audioStreamIndex === undefined &&
		closeTo((item.volume ?? 1) * (track.volume ?? 1), 1) &&
		!isAudioPitchShiftActive(getAudioPitchShiftSemitones(item)) &&
		!appendResolvedAudioEqSources(undefined, getAudioEqSettings(item)).some(isAudioEqStageActive) &&
		!isEqActive(track.audioEq) &&
		!hasActiveAudioEffects(getAudioEffects(item)) &&
		!item.audioNoiseReductionEnabled &&
		closeTo(item.audioFadeIn ?? 0, 0) &&
		closeTo(item.audioFadeOut ?? 0, 0)
	);
}

function sameSourceWindow(left: TimelineItem, right: TimelineItem): boolean {
	return (
		left.mediaId === right.mediaId &&
		left.from === right.from &&
		left.durationInFrames === right.durationInFrames &&
		(left.sourceStart ?? 0) === (right.sourceStart ?? 0) &&
		left.sourceEnd === right.sourceEnd &&
		(left.sourceFps ?? 0) === (right.sourceFps ?? 0) &&
		closeTo(left.speed ?? 1, right.speed ?? 1)
	);
}

function mediaHasAudio(media: MediaMetadata | undefined): boolean {
	if (!media) return false;
	if (media.hasAudio === false) return false;
	return Boolean(media.audioCodec) || media.tags.includes('audio');
}

function sourceFpsFor(item: TimelineItem, media: MediaMetadata | undefined, fps: number): number {
	if (item.sourceFps && item.sourceFps > 0) return item.sourceFps;
	return media && media.fps > 0 ? media.fps : fps;
}

/** Source seconds of the item's slice inside [startFrame, endFrame). */
function sourceWindow(
	item: TimelineItem,
	media: MediaMetadata | undefined,
	fps: number,
	startFrame: number,
	endFrame: number
) {
	const clipStart = Math.max(item.from, startFrame);
	const clipEnd = Math.min(item.from + item.durationInFrames, endFrame);
	const sourceStart =
		(item.sourceStart ?? 0) / sourceFpsFor(item, media, fps) + (clipStart - item.from) / fps;
	return {
		clipStart,
		clipEnd,
		sourceStart,
		sourceEnd: sourceStart + (clipEnd - clipStart) / fps
	};
}

function sortedNumbers(values: readonly number[]): number[] {
	return [...values].sort((left, right) => left - right);
}

function nearestBefore(values: readonly number[], target: number, tolerance: number) {
	let found: number | undefined;
	for (const value of values) {
		if (value <= target + tolerance) found = value;
		else break;
	}
	return found;
}

function nearestAfter(values: readonly number[], target: number, tolerance: number) {
	return values.find((value) => value >= target - tolerance);
}

function isAligned(values: readonly number[], target: number, tolerance: number): boolean {
	return values.some((value) => closeTo(value, target, tolerance));
}

function snapOption(
	from: number,
	to: number | undefined,
	fps: number,
	direction: 1 | -1
): SnapOption | undefined {
	if (to === undefined) return undefined;
	const deltaSeconds = to - from;
	if (Math.sign(deltaSeconds) !== direction || Math.abs(deltaSeconds) < 1e-6) return undefined;
	return {
		sourceSeconds: to,
		deltaSeconds,
		deltaFrames: Math.round(deltaSeconds * fps)
	};
}

/** Timeline-shape facts shared by the video and audio-only rules. */
interface RangeFacts {
	startFrame: number;
	endFrame: number;
	fps: number;
	tracks: TrackContext;
	items: TimelineItem[];
	mediaById: Map<string, MediaMetadata>;
}

interface AudioSourceItem {
	item: TimelineItem;
	track: TimelineTrack;
	gain: number;
}

/** Audio-bearing items the mixer would play in the range, before master gain. */
function audioSources(facts: RangeFacts, allItems: readonly TimelineItem[]): AudioSourceItem[] {
	const audioByLinkedGroup = new Map<string, TimelineItem[]>();
	for (const candidate of allItems) {
		if (candidate.type !== 'audio' || !candidate.linkedGroupId) continue;
		const list = audioByLinkedGroup.get(candidate.linkedGroupId);
		if (list) list.push(candidate);
		else audioByLinkedGroup.set(candidate.linkedGroupId, [candidate]);
	}
	const sources: AudioSourceItem[] = [];
	for (const item of facts.items) {
		if (item.timer && !item.audioDetached) {
			const track = facts.tracks.byId.get(item.trackId);
			if (isAudibleTrack(track, facts.tracks)) sources.push({ item, track: track!, gain: 1 });
			continue;
		}
		if ((item.type !== 'audio' && item.type !== 'video') || !item.mediaId) continue;
		if (item.type === 'video' && item.audioDetached) continue;
		if (item.type === 'video' && hasCompanion(item, audioByLinkedGroup)) continue;
		if (!mediaHasAudio(facts.mediaById.get(item.mediaId))) continue;
		const track = facts.tracks.byId.get(item.trackId);
		if (!isAudibleTrack(track, facts.tracks)) continue;
		sources.push({
			item,
			track: track!,
			gain: (item.volume ?? 1) * (track!.volume ?? 1)
		});
	}
	return sources;
}

function hasCompanion(
	video: TimelineItem,
	audioByLinkedGroup: ReadonlyMap<string, readonly TimelineItem[]>
): boolean {
	if (!video.linkedGroupId) return false;
	const candidates = audioByLinkedGroup.get(video.linkedGroupId);
	if (!candidates) return false;
	return candidates.some((candidate) => sameSourceWindow(candidate, video));
}

function masterAudioChanged(project: Project, tracks: TrackContext): boolean {
	const timeline = project.timeline;
	if (!timeline) return false;
	return (
		Boolean(timeline.masterMuted) ||
		!closeTo(timeline.masterVolumeDb ?? 0, 0) ||
		isEqActive(timeline.busAudioEq) ||
		[...tracks.byId.values()].some((track) => isEqActive(track.audioEq))
	);
}

function emptyPlan(
	format: ExportContainer,
	facts: Pick<RangeFacts, 'startFrame' | 'endFrame' | 'fps'>,
	blockers: InstantBlocker[]
): InstantPlan {
	const durationSeconds = Math.max(0, facts.endFrame - facts.startFrame) / Math.max(1, facts.fps);
	return {
		kind: 'render',
		format,
		parts: [],
		audioPlan: { mode: 'none', reasons: [] },
		blockers,
		startFrame: facts.startFrame,
		endFrame: facts.endFrame,
		durationSeconds,
		frameRate: facts.fps,
		rotation: 0,
		subtitleMode: 'none',
		reencodedSeconds: durationSeconds,
		estimatedBytes: 0
	};
}

/** A source range before merging and boundary checks. Clip frames are absent outside a timeline. */
export interface SourcePartDraft {
	itemIds: string[];
	mediaId: string;
	sourceStart: number;
	sourceEnd: number;
	clipStartFrame?: number;
	clipEndFrame?: number;
	/** Per-range override of the export's cut mode. */
	cuts?: 'exact' | 'fast';
}

interface DraftPart extends InstantPart {
	clipStartFrame?: number;
	clipEndFrame?: number;
	cuts?: 'exact' | 'fast';
}

/** Merge parts that continue the same source without a jump. */
function mergeContiguous(
	parts: readonly SourcePartDraft[],
	tolerance: (mediaId: string) => number
): DraftPart[] {
	const merged: DraftPart[] = [];
	for (const part of parts) {
		const previous = merged.at(-1);
		if (
			previous &&
			previous.mediaId === part.mediaId &&
			previous.clipEndFrame === part.clipStartFrame &&
			previous.cuts === part.cuts &&
			closeTo(previous.sourceEnd, part.sourceStart, tolerance(part.mediaId))
		) {
			previous.sourceEnd = part.sourceEnd;
			previous.clipEndFrame = part.clipEndFrame;
			previous.itemIds = [...previous.itemIds, ...part.itemIds];
			continue;
		}
		merged.push({ ...part, itemIds: [...part.itemIds], outputStart: 0 });
	}
	return merged;
}

interface BoundaryOptions {
	fps: number;
	cuts: 'exact' | 'fast';
	allowFast: boolean;
}

/**
 * True when `after` continues straight from `before` on the timeline but skips
 * source between them: the skipped source was removed (a jump cut, such as a
 * transcript edit or a ripple delete), so moving the cut outward would bring
 * removed words back. Only the inward snap, which trims a little more, is offered.
 */
function jumpCut(before: DraftPart | undefined, after: DraftPart | undefined): boolean {
	return (
		before !== undefined &&
		after !== undefined &&
		before.mediaId === after.mediaId &&
		before.clipEndFrame !== undefined &&
		before.clipEndFrame === after.clipStartFrame &&
		before.sourceEnd < after.sourceStart
	);
}

/** An inward snap must leave some of the clip. */
function within(value: number | undefined, start: number, end: number): number | undefined {
	return value !== undefined && value > start && value < end ? value : undefined;
}

function keyframeBlocker(
	part: DraftPart,
	keyframes: readonly number[],
	previous: number | undefined,
	fps: number,
	jump: boolean
): InstantBlocker {
	const itemId = part.itemIds[0]!;
	return {
		code: 'keyframe',
		itemIds: [itemId],
		frame: part.clipStartFrame,
		fix: {
			kind: 'snap-cut',
			itemId,
			edge: 'start',
			previous: jump ? undefined : snapOption(part.sourceStart, previous, fps, -1),
			next: snapOption(
				part.sourceStart,
				within(nearestAfter(keyframes, part.sourceStart, 0), part.sourceStart, part.sourceEnd),
				fps,
				1
			)
		}
	};
}

function outPointBlocker(
	part: DraftPart,
	cuts: readonly number[],
	next: number | undefined,
	fps: number,
	jump: boolean
): InstantBlocker {
	const itemId = part.itemIds.at(-1)!;
	return {
		code: 'out-point',
		itemIds: [itemId],
		frame: part.clipEndFrame,
		fix: {
			kind: 'snap-cut',
			itemId,
			edge: 'end',
			previous: snapOption(
				part.sourceEnd,
				within(nearestBefore(cuts, part.sourceEnd, 0), part.sourceStart, part.sourceEnd),
				fps,
				-1
			),
			next: jump ? undefined : snapOption(part.sourceEnd, next, fps, 1)
		}
	};
}

/**
 * Check each part's in and out points against keyframes and decode-order cuts.
 * Fast cuts move a start back to its keyframe and an end forward to a clean cut;
 * output times are recomputed so later parts follow without a gap.
 */
function applyBoundaries(
	parts: DraftPart[],
	sources: ReadonlyMap<string, InstantSourceInfo>,
	options: BoundaryOptions,
	blockers: InstantBlocker[]
): void {
	let outputCursor = 0;
	for (const [index, part] of parts.entries()) {
		const video = sources.get(part.mediaId)?.video;
		const fast = options.allowFast && (part.cuts ?? options.cuts) === 'fast';
		if (video) {
			const tolerance = frameTolerance(video.fps);
			const keyframes = sortedNumbers(video.keyframes);
			if (part.sourceStart > tolerance && !isAligned(keyframes, part.sourceStart, tolerance)) {
				const previous = nearestBefore(keyframes, part.sourceStart, 0);
				if (fast && previous !== undefined) {
					part.leadIn = part.sourceStart - previous;
					part.sourceStart = previous;
				} else {
					blockers.push(
						keyframeBlocker(part, keyframes, previous, options.fps, jumpCut(parts[index - 1], part))
					);
				}
			}
			const cuts = video.closedCuts;
			const atEnd = part.sourceEnd >= video.duration - tolerance;
			if (cuts && !atEnd && !isAligned(cuts, part.sourceEnd, tolerance)) {
				const next = nearestAfter(cuts, part.sourceEnd, 0);
				if (fast && next !== undefined) {
					part.leadOut = next - part.sourceEnd;
					part.sourceEnd = next;
				} else {
					blockers.push(
						outPointBlocker(part, cuts, next, options.fps, jumpCut(part, parts[index + 1]))
					);
				}
			}
		}
		part.outputStart = outputCursor;
		outputCursor += part.sourceEnd - part.sourceStart;
	}
}

function compareVideo(
	first: InstantVideoStream,
	other: InstantVideoStream
): SourceMismatchDetail | null {
	if (first.codec !== other.codec) return 'codec';
	if (first.codedWidth !== other.codedWidth || first.codedHeight !== other.codedHeight) {
		return 'size';
	}
	if (!closeTo(first.fps, other.fps, 0.01)) return 'frame-rate';
	if (first.rotation !== other.rotation) return 'rotation';
	if (first.colorKey !== other.colorKey) return 'color';
	if (first.configKey !== other.configKey) return 'decoder-config';
	return null;
}

function audioMatches(first: InstantAudioStream, other: InstantAudioStream): boolean {
	return (
		first.codec === other.codec &&
		first.sampleRate === other.sampleRate &&
		first.channels === other.channels &&
		first.configKey === other.configKey
	);
}

export interface SourcePartOptions {
	format: ExportContainer;
	/** Frame rate that snap deltas are expressed in. */
	fps: number;
	video: boolean;
	/** `copy` checks the parts' audio streams; `encode` and `none` skip them. */
	audio: 'copy' | 'encode' | 'none';
	cuts?: 'exact' | 'fast';
}

export interface SourcePartPlan {
	parts: InstantPart[];
	/** Reasons video cannot be copied. */
	blockers: InstantBlocker[];
	/** Reasons the parts' audio cannot be copied. */
	audioBlockers: InstantBlocker[];
	/** Whether any part's source carries audio. */
	hasAudio: boolean;
}

function videoStreamRules(
	parts: readonly DraftPart[],
	sources: ReadonlyMap<string, InstantSourceInfo>,
	format: ExportContainer,
	blockers: InstantBlocker[]
): void {
	const videos = parts.map((part) => sources.get(part.mediaId)?.video ?? null);
	const first = videos[0];
	parts.forEach((part, index) => {
		const video = videos[index];
		if (!video) {
			blockers.push({
				code: 'source-unread',
				itemIds: part.itemIds,
				frame: part.clipStartFrame
			});
			return;
		}
		const detail = first ? compareVideo(first, video) : null;
		if (detail) {
			blockers.push({
				code: 'source-mismatch',
				itemIds: part.itemIds,
				frame: part.clipStartFrame,
				detail
			});
		}
	});
	if (!first) return;
	const unsupported = !containerSupportsVideoCodec(format, first.codec);
	// Matroska cannot store rotation metadata, so a rotated source would play sideways.
	const rotationLost = first.rotation !== 0 && (format === 'webm' || format === 'mkv');
	if (unsupported || rotationLost) {
		blockers.push({
			code: 'container',
			itemIds: [],
			fix: {
				kind: 'use-container',
				format: !rotationLost && (first.codec === 'vp8' || first.codec === 'vp9') ? 'webm' : 'mp4'
			}
		});
	}
}

function audioStreamRules(
	parts: readonly DraftPart[],
	sources: ReadonlyMap<string, InstantSourceInfo>,
	format: ExportContainer,
	audioBlockers: InstantBlocker[]
): boolean {
	const streams = parts.map((part) => sources.get(part.mediaId)?.audio ?? null);
	const first = streams.find((stream) => stream !== null) ?? null;
	if (!first) return false;
	const silent = parts.filter((_, index) => streams[index] === null);
	if (silent.length > 0) {
		audioBlockers.push({
			code: 'muted-clip',
			itemIds: silent.flatMap((part) => part.itemIds)
		});
	}
	const mismatch = streams.findIndex((stream) => stream !== null && !audioMatches(first, stream));
	if (mismatch >= 0) {
		audioBlockers.push({
			code: 'audio-mismatch',
			itemIds: parts[mismatch]!.itemIds
		});
	}
	if (!containerSupportsAudioCodec(format, first.codec)) {
		audioBlockers.push({ code: 'audio-container', itemIds: [] });
	}
	return true;
}

/**
 * Source-level rules shared by the timeline planner and Quick Cut: merge contiguous
 * ranges, compare streams across sources, and check cut points.
 */
export function planSourceParts(
	drafts: readonly SourcePartDraft[],
	sources: ReadonlyMap<string, InstantSourceInfo>,
	options: SourcePartOptions
): SourcePartPlan {
	const blockers: InstantBlocker[] = [];
	const audioBlockers: InstantBlocker[] = [];
	const parts = mergeContiguous(drafts, (mediaId) =>
		frameTolerance(sources.get(mediaId)?.video?.fps ?? options.fps)
	);
	if (options.video) videoStreamRules(parts, sources, options.format, blockers);
	const hasAudio =
		options.audio === 'copy'
			? audioStreamRules(parts, sources, options.format, audioBlockers)
			: parts.some((part) => sources.get(part.mediaId)?.audio);
	const boundarySources = options.video
		? sources
		: new Map([...sources].map(([id, info]) => [id, { ...info, video: null }]));
	applyBoundaries(
		parts,
		boundarySources,
		{
			fps: options.fps,
			cuts: options.cuts ?? 'exact',
			// Fast cuts lengthen the copied video; an encoded mix follows the timeline instead.
			allowFast: options.audio !== 'encode' && audioBlockers.length === 0
		},
		blockers
	);
	return { parts: parts.map(publicPart), blockers, audioBlockers, hasAudio };
}

function finishPlan(
	base: Omit<InstantPlan, 'kind' | 'reencodedSeconds' | 'estimatedBytes' | 'durationSeconds'>,
	bitsPerSecond: (mediaId: string) => number,
	fps: number
): InstantPlan {
	const timelineSeconds = (base.endFrame - base.startFrame) / Math.max(1, fps);
	if (base.blockers.length > 0) {
		return {
			...base,
			kind: 'render',
			durationSeconds: timelineSeconds,
			reencodedSeconds: timelineSeconds,
			estimatedBytes: 0
		};
	}
	const durationSeconds = base.parts.reduce(
		(total, part) => total + (part.sourceEnd - part.sourceStart),
		0
	);
	const estimatedBytes = Math.ceil(
		base.parts.reduce(
			(total, part) =>
				total + (bitsPerSecond(part.mediaId) * (part.sourceEnd - part.sourceStart)) / 8,
			0
		)
	);
	return {
		...base,
		kind: base.audioPlan.mode === 'encode' ? 'instant-video' : 'instant',
		durationSeconds,
		reencodedSeconds: 0,
		estimatedBytes
	};
}

function resolveRange(project: Project, settings: InstantPlanSettings) {
	const total = projectOutputDurationFrames(project);
	const startFrame = Math.max(0, Math.floor(settings.range?.startFrame ?? 0));
	const endFrame = Math.min(total, Math.ceil(settings.range?.endFrame ?? total));
	return { startFrame, endFrame };
}

export function planInstantExport(input: InstantPlanInput): InstantPlan {
	const { project, settings } = input;
	const fps = project.metadata.fps;
	const { startFrame, endFrame } = resolveRange(project, settings);
	const format = settings.format;
	if (format === 'png-sequence' || format === 'jpeg-sequence' || format === 'webp-sequence') {
		return emptyPlan('mp4', { startFrame, endFrame, fps }, [{ code: 'format', itemIds: [] }]);
	}
	if (endFrame <= startFrame) {
		return emptyPlan(format, { startFrame, endFrame, fps }, [{ code: 'empty-range', itemIds: [] }]);
	}
	const timeline = project.timeline;
	const allItems = (timeline?.items ?? []).filter((item) => !item.disabled);
	const facts: RangeFacts = {
		startFrame,
		endFrame,
		fps,
		tracks: trackContext(timeline?.tracks ?? []),
		items: allItems.filter((item) => overlaps(item, startFrame, endFrame)),
		mediaById: new Map(input.media.map((media) => [media.id, media]))
	};
	return isVideoContainer(format)
		? planVideo(input, format, facts, allItems)
		: planAudioOnly(input, format, facts, allItems);
}

interface VisualScan {
	blockers: InstantBlocker[];
	videos: TimelineItem[];
	subtitles: TimelineItem[];
}

function scanVisuals(facts: RangeFacts): VisualScan {
	const scan: VisualScan = { blockers: [], videos: [], subtitles: [] };
	for (const item of facts.items) {
		// Sequence grades apply even when their track is hidden.
		if (item.type === 'adjustment' && item.sequenceColorGrade) {
			scan.blockers.push(overlay(item, facts.startFrame));
			continue;
		}
		if (!isVisible(item, facts.tracks)) continue;
		if (item.type === 'video') scan.videos.push(item);
		else if (item.type === 'subtitle') scan.subtitles.push(item);
		else if (VISUAL_TRACK_KINDS.has(item.type)) scan.blockers.push(overlay(item, facts.startFrame));
	}
	return scan;
}

/** One visible track of untouched video clips, end to end, becomes the source ranges. */
function videoDrafts(
	project: Project,
	facts: RangeFacts,
	videos: readonly TimelineItem[],
	blockers: InstantBlocker[]
): SourcePartDraft[] {
	const { startFrame, endFrame, fps, mediaById } = facts;
	const trackIds = [...new Set(videos.map((item) => item.trackId))];
	const mainTrack = trackIds[0]!;
	if (trackIds.length > 1) {
		const extra = videos.filter((item) => item.trackId !== mainTrack);
		blockers.push({
			code: 'multiple-tracks',
			itemIds: extra.map((item) => item.id),
			frame: Math.max(startFrame, Math.min(...extra.map((item) => item.from))),
			fix: { kind: 'show-on-timeline', itemIds: extra.map((item) => item.id) }
		});
	}
	const clips = videos
		.filter((item) => item.trackId === mainTrack)
		.sort((left, right) => left.from - right.from);
	const transitionItemIds = new Set<string>();
	for (const entry of project.timeline?.transitions ?? []) {
		transitionItemIds.add(entry.fromItemId);
		transitionItemIds.add(entry.toItemId);
	}
	const drafts: SourcePartDraft[] = [];
	let cursor = startFrame;
	for (const clip of clips) {
		if (clip.from > cursor) blockers.push(gap(cursor, clip.from));
		cursor = Math.max(cursor, clip.from + clip.durationInFrames);
		const media = clip.mediaId ? mediaById.get(clip.mediaId) : undefined;
		if (!media || !clip.mediaId) {
			blockers.push({
				code: 'missing-media',
				itemIds: [clip.id],
				frame: clip.from
			});
			continue;
		}
		const frame = Math.max(startFrame, clip.from);
		const showClip: InstantFix = {
			kind: 'show-on-timeline',
			itemIds: [clip.id]
		};
		if (!unmodifiedVideo(clip, media)) {
			blockers.push({
				code: 'edited-video',
				itemIds: [clip.id],
				frame,
				fix: showClip
			});
		}
		if (transitionItemIds.has(clip.id)) {
			blockers.push({
				code: 'transition',
				itemIds: [clip.id],
				frame,
				fix: showClip
			});
		}
		const window = sourceWindow(clip, media, fps, startFrame, endFrame);
		drafts.push({
			itemIds: [clip.id],
			mediaId: clip.mediaId,
			sourceStart: window.sourceStart,
			sourceEnd: window.sourceEnd,
			clipStartFrame: window.clipStart,
			clipEndFrame: window.clipEnd
		});
	}
	if (cursor < endFrame) blockers.push(gap(cursor, endFrame));
	return drafts;
}

function planVideo(
	input: InstantPlanInput,
	format: VideoContainer,
	facts: RangeFacts,
	allItems: readonly TimelineItem[]
): InstantPlan {
	const { project, settings, sources } = input;
	const { startFrame, endFrame, fps, mediaById } = facts;
	const { blockers, videos, subtitles } = scanVisuals(facts);
	if (videos.length === 0) {
		return emptyPlan(format, facts, [...blockers, { code: 'no-video', itemIds: [] }]);
	}
	const drafts = videoDrafts(project, facts, videos, blockers);
	const first = drafts[0] ? sources.get(drafts[0].mediaId)?.video : undefined;
	const firstMedia = drafts[0] ? mediaById.get(drafts[0].mediaId) : undefined;
	if (first && firstMedia)
		outputGates(project, settings, format, first, firstMedia, drafts, blockers);
	const subtitleMode = captionGates(subtitles, settings, format, startFrame, blockers);
	const heard = audioSources(facts, allItems);
	const audioReasons = timelineAudioReasons(project, facts, allItems, heard, drafts);
	const sourcePlan = planSourceParts(drafts, sources, {
		format,
		fps,
		video: true,
		audio: heard.length === 0 ? 'none' : audioReasons.length > 0 ? 'encode' : 'copy',
		cuts: settings.cuts
	});
	blockers.push(...sourcePlan.blockers);
	// Homogeneous HDR-only exports copy packets directly and keep HDR tags.
	// Once anything forces rendering (edits, overlays, or mixing with SDR), HDR converts to BT.709.
	if (blockers.length > 0) {
		const hdrDraft = drafts.find((draft) => {
			const video = sources.get(draft.mediaId)?.video;
			return video ? isHdrColorKey(video.colorKey, video.codec) : false;
		});
		if (hdrDraft) {
			blockers.push({
				code: 'hdr-source',
				itemIds: hdrDraft.itemIds,
				frame: hdrDraft.clipStartFrame
			});
		}
	}
	audioReasons.push(...sourcePlan.audioBlockers);
	let audioPlan: InstantAudioPlan = { mode: 'none', reasons: [] };
	if (audioReasons.length > 0) {
		audioPlan = {
			mode: 'encode',
			codec: defaultAudioCodecFor(format),
			reasons: audioReasons
		};
	} else if (heard.length > 0 && sourcePlan.parts[0]) {
		audioPlan = {
			mode: 'copy',
			codec: sources.get(sourcePlan.parts[0].mediaId)?.audio?.codec,
			reasons: []
		};
	}
	return finishPlan(
		{
			format,
			parts: sourcePlan.parts,
			audioPlan,
			blockers,
			startFrame,
			endFrame,
			videoCodec: first?.codec,
			frameRate: first?.fps ?? fps,
			rotation: first?.rotation ?? 0,
			subtitleMode
		},
		(mediaId) => mediaById.get(mediaId)?.bitrate ?? 0,
		fps
	);
}

function publicPart(part: DraftPart): InstantPart {
	const { clipStartFrame: _start, clipEndFrame: _end, cuts: _cuts, ...rest } = part;
	return rest;
}

function overlay(item: TimelineItem, startFrame: number): InstantBlocker {
	return {
		code: 'overlay',
		itemIds: [item.id],
		frame: Math.max(startFrame, item.from),
		fix: { kind: 'show-on-timeline', itemIds: [item.id] }
	};
}

function gap(from: number, to: number): InstantBlocker {
	return {
		code: 'gap',
		itemIds: [],
		frame: from,
		fix: { kind: 'close-gap', frame: from, durationInFrames: to - from }
	};
}

function outputGates(
	project: Project,
	settings: InstantPlanSettings,
	format: VideoContainer,
	video: InstantVideoStream,
	media: MediaMetadata,
	parts: readonly SourcePartDraft[],
	blockers: InstantBlocker[]
): void {
	const itemIds = parts.flatMap((part) => part.itemIds);
	if (!closeTo(project.metadata.fps, video.fps, 0.01)) {
		blockers.push({ code: 'frame-rate', itemIds });
	}
	const canvas = project.metadata;
	if (canvas.width !== media.width || canvas.height !== media.height) {
		blockers.push({
			code: 'canvas-size',
			itemIds,
			fix: {
				kind: 'set-canvas-size',
				width: media.width,
				height: media.height
			}
		});
	} else if (
		(settings.width ?? canvas.width) !== canvas.width ||
		(settings.height ?? canvas.height) !== canvas.height
	) {
		blockers.push({
			code: 'output-size',
			itemIds: [],
			fix: {
				kind: 'use-source-size',
				width: canvas.width,
				height: canvas.height
			}
		});
	}
	const requested = settings.codec ?? defaultVideoCodecFor(format);
	if (containerSupportsVideoCodec(format, video.codec) && requested !== video.codec) {
		blockers.push({
			code: 'video-codec',
			itemIds: [],
			fix: { kind: 'use-source-codec', codec: video.codec }
		});
	}
}

function captionGates(
	subtitles: readonly TimelineItem[],
	settings: InstantPlanSettings,
	format: VideoContainer,
	startFrame: number,
	blockers: InstantBlocker[]
): InstantPlan['subtitleMode'] {
	const mode = settings.subtitleMode ?? 'burn';
	if (subtitles.length === 0 || mode === 'none') return 'none';
	if (mode === 'sidecar') return 'sidecar';
	if (mode === 'embedded' && (format === 'webm' || format === 'mkv')) return 'embedded';
	blockers.push({
		code: mode === 'burn' ? 'captions-burn' : 'captions-embed',
		itemIds: subtitles.map((item) => item.id),
		frame: Math.max(startFrame, Math.min(...subtitles.map((item) => item.from))),
		fix: { kind: 'use-sidecar-captions' }
	});
	return 'none';
}

/** Timeline reasons the clips' own audio cannot simply be copied. */
function timelineAudioReasons(
	project: Project,
	facts: RangeFacts,
	allItems: readonly TimelineItem[],
	heard: readonly AudioSourceItem[],
	drafts: readonly SourcePartDraft[]
): InstantBlocker[] {
	if (heard.length === 0) return [];
	const reasons: InstantBlocker[] = [];
	const clipById = new Map(allItems.map((item) => [item.id, item]));
	const clips = drafts.flatMap((draft) => draft.itemIds).map((id) => clipById.get(id)!);
	const draftClipById = new Map(clips.map((clip) => [clip.id, clip]));
	const clipsByWindowKey = new Map<string, TimelineItem[]>();
	const windowKey = (item: TimelineItem): string =>
		`${item.mediaId ?? ''}|${item.from}|${item.durationInFrames}|${item.sourceStart ?? 0}|${item.sourceEnd ?? ''}|${item.sourceFps ?? 0}`;
	for (const clip of clips) {
		const key = windowKey(clip);
		const list = clipsByWindowKey.get(key);
		if (list) list.push(clip);
		else clipsByWindowKey.set(key, [clip]);
	}
	const ownedClips = new Set<string>();
	for (const source of heard) {
		const owner =
			source.item.type === 'video'
				? draftClipById.get(source.item.id)
				: clipsByWindowKey
						.get(windowKey(source.item))
						?.find((clip) => sameSourceWindow(clip, source.item));
		const frame = Math.max(facts.startFrame, source.item.from);
		if (!owner || ownedClips.has(owner.id)) {
			reasons.push({ code: 'other-audio', itemIds: [source.item.id], frame });
			continue;
		}
		ownedClips.add(owner.id);
		if (source.gain === 0) {
			reasons.push({ code: 'muted-clip', itemIds: [source.item.id], frame });
		} else if (!unmodifiedAudio(source.item, source.track)) {
			reasons.push({
				code: 'edited-audio',
				itemIds: [source.item.id],
				frame,
				fix: { kind: 'show-on-timeline', itemIds: [source.item.id] }
			});
		}
	}
	const silent = clips.filter((clip) => !ownedClips.has(clip.id)).map((clip) => clip.id);
	if (ownedClips.size > 0 && silent.length > 0) {
		reasons.push({
			code: 'muted-clip',
			itemIds: silent,
			frame: clipById.get(silent[0]!)?.from
		});
	}
	if (masterAudioChanged(project, facts.tracks))
		reasons.push({ code: 'master-audio', itemIds: [] });
	return reasons;
}

/** Audio-only exports copy packets when one lane of untouched clips matches the output codec. */
function planAudioOnly(
	input: InstantPlanInput,
	format: AudioContainer,
	facts: RangeFacts,
	allItems: readonly TimelineItem[]
): InstantPlan {
	const { project, sources } = input;
	const { startFrame, endFrame, fps, mediaById } = facts;
	const blockers: InstantBlocker[] = [];
	const heard = audioSources(facts, allItems).sort(
		(left, right) => left.item.from - right.item.from
	);
	if (heard.length === 0) {
		return emptyPlan(format, facts, [{ code: 'no-audio', itemIds: [] }]);
	}
	const lane = heard[0]!.track.id;
	const extra = heard.filter((source) => source.track.id !== lane);
	if (extra.length > 0) {
		blockers.push({
			code: 'other-audio',
			itemIds: extra.map((source) => source.item.id)
		});
	}
	if (masterAudioChanged(project, facts.tracks))
		blockers.push({ code: 'master-audio', itemIds: [] });
	const drafts: SourcePartDraft[] = [];
	let cursor = startFrame;
	for (const source of heard.filter((entry) => entry.track.id === lane)) {
		const item = source.item;
		if (item.from > cursor) blockers.push(gap(cursor, item.from));
		cursor = Math.max(cursor, item.from + item.durationInFrames);
		const media = item.mediaId ? mediaById.get(item.mediaId) : undefined;
		if (!item.mediaId || !media) {
			blockers.push({
				code: 'missing-media',
				itemIds: [item.id],
				frame: item.from
			});
			continue;
		}
		if (!sources.get(item.mediaId)?.audio) {
			blockers.push({
				code: 'source-unread',
				itemIds: [item.id],
				frame: item.from
			});
			continue;
		}
		if (source.gain === 0 || !unmodifiedAudio(item, source.track)) {
			blockers.push({
				code: source.gain === 0 ? 'muted-clip' : 'edited-audio',
				itemIds: [item.id],
				frame: Math.max(startFrame, item.from),
				fix: { kind: 'show-on-timeline', itemIds: [item.id] }
			});
		}
		const window = sourceWindow(item, media, fps, startFrame, endFrame);
		drafts.push({
			itemIds: [item.id],
			mediaId: item.mediaId,
			sourceStart: window.sourceStart,
			sourceEnd: window.sourceEnd,
			clipStartFrame: window.clipStart,
			clipEndFrame: window.clipEnd
		});
	}
	if (cursor < endFrame) blockers.push(gap(cursor, endFrame));
	const sourcePlan = planSourceParts(drafts, sources, {
		format,
		fps,
		video: false,
		audio: 'copy'
	});
	// A matching codec always fits its own container; a different one is the single reason.
	blockers.push(
		...sourcePlan.blockers,
		...sourcePlan.audioBlockers.filter((blocker) => blocker.code !== 'audio-container')
	);
	const codec = audioContainerCodec(format);
	const firstAudio = sourcePlan.parts[0] ? sources.get(sourcePlan.parts[0].mediaId)?.audio : null;
	if (firstAudio && firstAudio.codec !== codec) blockers.push({ code: 'audio-codec', itemIds: [] });
	return finishPlan(
		{
			format,
			parts: sourcePlan.parts,
			audioPlan: { mode: 'copy', codec, reasons: [] },
			blockers,
			startFrame,
			endFrame,
			frameRate: fps,
			rotation: 0,
			subtitleMode: 'none'
		},
		// Packet copy keeps the source audio bitrate; 128 kb/s is a typical speech track.
		() => 128_000,
		fps
	);
}
