/*
 * Read-only timeline quality diagnostics shared by `timeline.check` and the
 * "Check video" menu next to Export. Every finding carries a time, item ids,
 * structured details for localized UI rendering, one short English sentence
 * for agents and, when a safe automatic fix exists, the exact editor command
 * and arguments to run.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { dbToLinearGain, linearGainToDb } from '../media/clip-fades';
import type { MediaPoolEntry } from '../media/pool.svelte';
import { mediaDrawGeometry } from '../media/render-geometry';
import { formatTimelinePreviewTimecode } from '../preview/timeline-preview-scrub';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { buildShapeMaskTrackIndex, shapeMasksForTrack } from '../shapes/masks';
import { findAudioTail } from './audio-tail';
import type { SourceRange } from './source-range';
import { trackRangeIsOpen } from './track-occupancy';
import { getItemSourceSpanSeconds, sourceSecondsToTimelineFrame } from './utils/media-item-frames';
import {
	effectiveMediaTracks,
	isAudioTrack,
	isTrackEffectivelyLocked,
	stackedMediaTracks,
	trackBadges
} from './utils/track-groups';
import {
	captionTimelineOffset,
	resolveTranscriptCaptionTiming
} from '../transcript/caption-source-mapping';
import type { TranscriptWord } from '../transcript/cues';
import { timelineTranscriptWords } from '../transcript/source-transcript-model';
import { isPortraitCanvas } from '../typography/caption-style-presets';
import { layoutTextBlock, lineInkWidth } from '../typography/text-block-layout';
import { getTextItemSpans } from '../typography/text-item-spans';
import type { TextMeasurer } from '../typography/text-measurer';

export const TIMELINE_CHECK_IDS = [
	'gaps',
	'short_clips',
	'text_overlap',
	'text_safe_area',
	'text_readability',
	'mid_word_cut',
	'overlapping_speech',
	'silent_stretches',
	'volume_jumps',
	'caption_sync',
	'past_source_end',
	'missing_media',
	'upscaled_media',
	'black_frames'
] as const;

export type TimelineCheckId = (typeof TIMELINE_CHECK_IDS)[number];

export interface TimelineCheckLimits {
	min_gap_frames?: number;
	min_clip_frames?: number;
	max_cps?: number;
	safe_margin_percent?: number;
	min_silence_seconds?: number;
	max_volume_jump_db?: number;
	max_caption_drift_frames?: number;
	max_scale_percent?: number;
	mid_word_margin_seconds?: number;
}

export type TimelineCheckFix =
	| { command: 'gap.close'; args: { frame: number; trackId: string } }
	| { command: 'clip.delete'; args: { itemIds: string[] } }
	| { command: 'clip.rippleDelete'; args: { itemIds: string[] } }
	| {
			command: 'item.transform';
			args: {
				itemId: string;
				transform: { x?: number; y?: number };
			};
	  }
	| { command: 'clip.trim'; args: { itemId: string; edge: 'start' | 'end'; frame: number } }
	| { command: 'audio.gain'; args: { itemId: string; gain: number } }
	| { command: 'clip.move'; args: { itemId: string; frame: number; trackId: string } }
	| { command: 'audio.trimToPicture'; args: Record<string, never> };

export type TimelineCheckFindingDetails =
	| { kind: 'gaps'; track: string; seconds: string; frames: number }
	| { kind: 'short_clips'; label: string; frames: number; minFrames: number }
	| { kind: 'text_overlap_pair'; upper: string; lower: string }
	| { kind: 'text_covered'; cover: string; text: string }
	| { kind: 'text_safe_area'; label: string }
	| { kind: 'text_readability_text'; label: string; cps: number; maxCps: number }
	| { kind: 'text_readability_caption'; text: string; cps: number; maxCps: number }
	| { kind: 'mid_word_cut_start'; label: string; word: string }
	| { kind: 'mid_word_cut_end'; label: string; word: string }
	| { kind: 'overlapping_speech'; first: string; second: string; seconds: string }
	| { kind: 'silent_stretches'; seconds: string }
	| { kind: 'volume_jumps'; deltaDb: string; first: string; second: string }
	| { kind: 'caption_sync_missing_clip'; label: string }
	| { kind: 'caption_sync_timing'; label: string; clip: string }
	| { kind: 'caption_sync_drift'; label: string; clip: string; seconds: string }
	| {
			kind: 'past_source_end';
			label: string;
			endSeconds: string;
			fileName: string;
			fileSeconds: string;
	  }
	| { kind: 'missing_media'; label: string }
	| {
			kind: 'upscaled_media';
			label: string;
			width: number;
			height: number;
			percent: number;
			maxPercent: number;
	  }
	| { kind: 'black_frames_start_gap'; frames: number; seconds: string }
	| { kind: 'black_frames_start' }
	| { kind: 'black_frames_end_tail'; frames: number; seconds: string }
	| { kind: 'black_frames_end' }
	| { kind: 'black_frames_clip_start'; label: string }
	| { kind: 'black_frames_clip_end'; label: string };

export interface TimelineCheckFinding {
	check: TimelineCheckId;
	frame: number;
	time_seconds: number;
	timecode: string;
	item_ids: string[];
	message: string;
	details: TimelineCheckFindingDetails;
	fix?: TimelineCheckFix;
}

export interface TimelineCheckSkipped {
	check: TimelineCheckId;
	reason: string;
	untranscribed_count: number;
}

export interface TimelineCheckInput {
	items: readonly TimelineItem[];
	tracks: readonly TimelineTrack[];
	fps: number;
	canvasWidth: number;
	canvasHeight: number;
	mediaEntries: ReadonlyMap<string, MediaPoolEntry>;
	offlineMediaIds?: ReadonlySet<string>;
	transcriptWordsByMedia?: ReadonlyMap<string, readonly TranscriptWord[]>;
	sourceSilencesByMedia?: ReadonlyMap<string, readonly SourceRange[]>;
	/** Whether nobody speaks at a source second. Undefined where the sound was not measured. */
	isQuietAt?: (mediaId: string, seconds: number) => boolean | undefined;
	sourceLoudnessByMedia?: ReadonlyMap<string, number>;
	clipBlackEdgesByItem?: ReadonlyMap<string, { start: boolean; end: boolean }>;
	checks?: readonly TimelineCheckId[];
	limits?: TimelineCheckLimits;
	textMeasurer?: TextMeasurer;
	canCloseGap?: (trackId: string, frame: number) => boolean;
}

export interface TimelineCheckReport {
	checked: TimelineCheckId[];
	count: number;
	findings: TimelineCheckFinding[];
	skipped: TimelineCheckSkipped[];
}

interface Rect {
	left: number;
	top: number;
	right: number;
	bottom: number;
}

const DEFAULT_LIMITS: Required<TimelineCheckLimits> = {
	min_gap_frames: 1,
	min_clip_frames: 5,
	max_cps: 20,
	safe_margin_percent: 5,
	min_silence_seconds: 2,
	max_volume_jump_db: 6,
	max_caption_drift_frames: 2,
	max_scale_percent: 150,
	mid_word_margin_seconds: 0.04
};

const BLACK_HEX = /^#(?:000|000000|000000ff)$/i;
const MIN_TEXT_COVER_RATIO = 0.15;
const MIN_OPAQUE_COVER_ALPHA = 0.8;

function roundSec(frames: number, fps: number): number {
	return Math.round((frames / Math.max(1, fps)) * 1000) / 1000;
}

function parseFontSizePx(cssFont: string): number {
	const match = /(\d+(?:\.\d+)?)px/.exec(cssFont);
	return match ? Number.parseFloat(match[1]!) : 16;
}

/** Deterministic measurer used when no canvas context is available. */
function createFallbackTextMeasurer(): TextMeasurer {
	return {
		measure(text, cssFont, letterSpacing) {
			if (!text) return 0;
			const fontSize = parseFontSizePx(cssFont);
			return text.length * fontSize * 0.56 + Math.max(0, text.length - 1) * letterSpacing;
		},
		fontMetrics(cssFont) {
			const fontSize = parseFontSizePx(cssFont);
			return { ascent: fontSize * 0.8, descent: fontSize * 0.2 };
		}
	};
}

/** Short English finding summary for agents, built in one place from structured details. */
export function formatAgentFindingMessage(details: TimelineCheckFindingDetails): string {
	switch (details.kind) {
		case 'gaps':
			return `Gap of ${details.seconds}s (${details.frames} frames) on ${details.track}.`;
		case 'short_clips':
			return `Clip "${details.label}" is ${details.frames} frame${details.frames === 1 ? '' : 's'} long (minimum ${details.minFrames}).`;
		case 'text_overlap_pair':
			return `Text "${details.upper}" overlaps "${details.lower}" on screen.`;
		case 'text_covered':
			return `"${details.cover}" sits above text "${details.text}" and covers it.`;
		case 'text_safe_area':
			return `Text "${details.label}" sits outside the safe area.`;
		case 'text_readability_text':
			return `Text "${details.label}" reads at ${details.cps} characters per second (limit ${details.maxCps}).`;
		case 'text_readability_caption':
			return `Caption "${details.text}" reads at ${details.cps} characters per second (limit ${details.maxCps}).`;
		case 'mid_word_cut_start':
			return `Clip "${details.label}" starts mid-word on "${details.word}".`;
		case 'mid_word_cut_end':
			return `Clip "${details.label}" ends mid-word on "${details.word}".`;
		case 'overlapping_speech':
			return `Two speaking clips ("${details.first}" and "${details.second}") overlap for ${details.seconds}s.`;
		case 'silent_stretches':
			return `Silent stretch of ${details.seconds}s.`;
		case 'volume_jumps':
			return `Volume jumps by ${details.deltaDb} dB between "${details.first}" and "${details.second}".`;
		case 'caption_sync_missing_clip':
			return `Captions "${details.label}" belong to a clip that is no longer on the timeline.`;
		case 'caption_sync_timing':
			return `Captions "${details.label}" do not match the speed or trim of "${details.clip}".`;
		case 'caption_sync_drift':
			return `Captions "${details.label}" are out of sync with "${details.clip}" by ${details.seconds}s.`;
		case 'past_source_end':
			return `Clip "${details.label}" runs to ${details.endSeconds}s, past the end of "${details.fileName}" (${details.fileSeconds}s).`;
		case 'missing_media':
			return `Clip "${details.label}" references missing or offline media.`;
		case 'upscaled_media':
			return `Clip "${details.label}" (${details.width}x${details.height}) is enlarged to ${details.percent}% (limit ${details.maxPercent}%).`;
		case 'black_frames_start_gap':
			return `Video starts with ${details.frames} black frame${details.frames === 1 ? '' : 's'} (${details.seconds}s).`;
		case 'black_frames_start':
			return 'Video starts on a black frame.';
		case 'black_frames_end_tail':
			return `Video ends with ${details.frames} black frame${details.frames === 1 ? '' : 's'} (${details.seconds}s) after the picture ends.`;
		case 'black_frames_end':
			return 'Video ends on a black frame.';
		case 'black_frames_clip_start':
			return `Clip "${details.label}" starts on a black frame.`;
		case 'black_frames_clip_end':
			return `Clip "${details.label}" ends on a black frame.`;
	}
}

function makeFinding(
	fps: number,
	check: TimelineCheckId,
	frame: number,
	itemIds: string[],
	details: TimelineCheckFindingDetails,
	fix?: TimelineCheckFix
): TimelineCheckFinding {
	const safeFrame = Math.max(0, Math.round(frame));
	const finding: TimelineCheckFinding = {
		check,
		frame: safeFrame,
		time_seconds: roundSec(safeFrame, fps),
		timecode: formatTimelinePreviewTimecode(safeFrame, fps),
		item_ids: itemIds,
		message: formatAgentFindingMessage(details),
		details
	};
	if (fix) finding.fix = fix;
	return finding;
}

function itemText(item: TimelineItem): string {
	if (item.type === 'text') {
		const spans = getTextItemSpans(item);
		if (spans.length > 0) return spans.map((span) => span.text).join('\n');
		return item.text ?? '';
	}
	return item.text ?? '';
}

function isVisualPicture(item: TimelineItem): boolean {
	return (
		item.type === 'video' ||
		item.type === 'image' ||
		item.type === 'shape' ||
		item.type === 'background' ||
		item.type === 'lottie' ||
		item.type === 'composition'
	);
}

function isAnyVisibleVisual(item: TimelineItem): boolean {
	return isVisualPicture(item) || item.type === 'text' || item.type === 'subtitle';
}

function rectArea(rect: Rect): number {
	return Math.max(0, rect.right - rect.left) * Math.max(0, rect.bottom - rect.top);
}

function rectIntersectionArea(a: Rect, b: Rect): number {
	const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
	const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
	return w > 0 && h > 0 ? w * h : 0;
}

function rectsOverlap(a: Rect, b: Rect): boolean {
	return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

/**
 * Resolve real laid-out text bounds on the canvas using the same box dimensions
 * as `ItemRasterizer` and `preview-layer.svelte`, plus the painted text
 * background when one is set.
 */
function textContentRect(
	item: TimelineItem,
	canvasWidth: number,
	canvasHeight: number,
	measurer: TextMeasurer,
	overrideText?: string
): Rect | null {
	const layoutWidth = Math.max(
		1,
		Math.round(item.textLayoutSize?.width ?? item.transform?.width ?? canvasWidth)
	);
	const layoutHeight = Math.max(
		1,
		Math.round(item.textLayoutSize?.height ?? item.transform?.height ?? canvasHeight)
	);
	const layoutInput =
		overrideText !== undefined ? { ...item, text: overrideText, textSpans: undefined } : item;
	const layout = layoutTextBlock(layoutInput, layoutWidth, layoutHeight, measurer);

	let localLeft = Number.POSITIVE_INFINITY;
	let localTop = Number.POSITIVE_INFINITY;
	let localRight = Number.NEGATIVE_INFINITY;
	let localBottom = Number.NEGATIVE_INFINITY;

	const visibleLines = layout.lines.filter((line) => line.text.trim().length > 0);
	const lines = visibleLines.length > 0 ? visibleLines : layout.lines;
	for (const line of lines) {
		const inkW = Math.max(0, lineInkWidth(line));
		if (inkW <= 0 && !layout.background) continue;
		localLeft = Math.min(localLeft, line.startX);
		localTop = Math.min(localTop, line.top);
		localRight = Math.max(localRight, line.startX + inkW);
		localBottom = Math.max(localBottom, line.top + line.lineHeightPx);
	}

	if (layout.background) {
		const bg = layout.background;
		localLeft = Math.min(localLeft, bg.x);
		localTop = Math.min(localTop, bg.y);
		localRight = Math.max(localRight, bg.x + bg.width);
		localBottom = Math.max(localBottom, bg.y + bg.height);
	}

	if (
		!Number.isFinite(localLeft) ||
		!Number.isFinite(localTop) ||
		!Number.isFinite(localRight) ||
		!Number.isFinite(localBottom)
	) {
		return null;
	}

	const geometry = mediaDrawGeometry(item, layoutWidth, layoutHeight, canvasWidth, canvasHeight);
	const scaleX = item.transform?.scaleX ?? 1;
	const scaleY = item.transform?.scaleY ?? 1;
	const ratioX = geometry.drawWidth / layoutWidth;
	const ratioY = geometry.drawHeight / layoutHeight;
	const x0 = geometry.centerX + (localLeft * ratioX - geometry.anchorX) * scaleX;
	const x1 = geometry.centerX + (localRight * ratioX - geometry.anchorX) * scaleX;
	const y0 = geometry.centerY + (localTop * ratioY - geometry.anchorY) * scaleY;
	const y1 = geometry.centerY + (localBottom * ratioY - geometry.anchorY) * scaleY;
	return {
		left: Math.min(x0, x1),
		top: Math.min(y0, y1),
		right: Math.max(x0, x1),
		bottom: Math.max(y0, y1)
	};
}

/**
 * Resolve the visible cropped rectangle of a picture/shape/video layer on the
 * canvas using the renderer's `mediaDrawGeometry` viewport.
 */
function pictureVisibleRect(
	item: TimelineItem,
	canvasWidth: number,
	canvasHeight: number,
	media?: MediaMetadata
): Rect {
	const sourceW = Math.max(
		1,
		item.compositionWidth ??
			item.sourceWidth ??
			media?.width ??
			item.transform?.width ??
			canvasWidth
	);
	const sourceH = Math.max(
		1,
		item.compositionHeight ??
			item.sourceHeight ??
			media?.height ??
			item.transform?.height ??
			canvasHeight
	);
	const geometry = mediaDrawGeometry(item, sourceW, sourceH, canvasWidth, canvasHeight);
	const viewport = geometry.viewportRect;
	const scaleX = item.transform?.scaleX ?? 1;
	const scaleY = item.transform?.scaleY ?? 1;
	const x0 = geometry.centerX + (viewport.x - geometry.anchorX) * scaleX;
	const x1 = geometry.centerX + (viewport.x + viewport.width - geometry.anchorX) * scaleX;
	const y0 = geometry.centerY + (viewport.y - geometry.anchorY) * scaleY;
	const y1 = geometry.centerY + (viewport.y + viewport.height - geometry.anchorY) * scaleY;
	return {
		left: Math.min(x0, x1),
		top: Math.min(y0, y1),
		right: Math.max(x0, x1),
		bottom: Math.max(y0, y1)
	};
}

function isOpaqueCoveringPicture(item: TimelineItem): boolean {
	if (!isVisualPicture(item)) return false;
	if (item.type === 'shape' && (item.isMask === true || item.fillEnabled === false)) return false;
	if ((item.transform?.opacity ?? 1) < MIN_OPAQUE_COVER_ALPHA) return false;
	if (item.blendMode && item.blendMode !== 'normal') return false;
	return true;
}

function isAudibleItem(
	item: TimelineItem,
	trackMap: ReadonlyMap<string, TimelineTrack>,
	mediaEntries: ReadonlyMap<string, MediaPoolEntry>,
	soloActive: boolean
): boolean {
	if (item.disabled) return false;
	if (item.type !== 'audio' && item.type !== 'video') return false;
	if (item.type === 'video' && item.audioDetached) return false;
	const track = trackMap.get(item.trackId);
	if (!track || track.muted || (soloActive && !track.solo)) return false;
	if ((item.volume ?? 1) <= 0) return false;
	if ((track.volume ?? 1) <= 0) return false;
	if (item.type === 'video' && item.mediaId) {
		const media = mediaEntries.get(item.mediaId)?.media;
		if (media && media.hasAudio === false) return false;
	}
	return true;
}

function mergeFrameRanges(ranges: Array<[number, number]>): Array<[number, number]> {
	if (ranges.length === 0) return [];
	const sorted = ranges
		.filter(([start, end]) => end > start)
		.toSorted((left, right) => left[0] - right[0] || left[1] - right[1]);
	if (sorted.length === 0) return [];
	const merged: Array<[number, number]> = [[sorted[0]![0], sorted[0]![1]]];
	for (let i = 1; i < sorted.length; i++) {
		const [start, end] = sorted[i]!;
		const last = merged[merged.length - 1]!;
		if (start <= last[1]) {
			last[1] = Math.max(last[1], end);
		} else {
			merged.push([start, end]);
		}
	}
	return merged;
}

interface IndexedWords {
	words: readonly TranscriptWord[];
	maxEnds: number[];
}

interface IndexedRanges {
	ranges: readonly SourceRange[];
	maxEnds: number[];
}

function buildIndexedWords(words: readonly TranscriptWord[]): IndexedWords {
	let sorted = true;
	for (let i = 1; i < words.length; i++) {
		if (words[i]!.startSeconds < words[i - 1]!.startSeconds) {
			sorted = false;
			break;
		}
	}
	const list = sorted ? words : words.toSorted((a, b) => a.startSeconds - b.startSeconds);
	const maxEnds = new Array<number>(list.length);
	let maxEnd = Number.NEGATIVE_INFINITY;
	for (let i = 0; i < list.length; i++) {
		const end = list[i]!.endSeconds;
		if (end > maxEnd) maxEnd = end;
		maxEnds[i] = maxEnd;
	}
	return { words: list, maxEnds };
}

function buildIndexedRanges(ranges: readonly SourceRange[]): IndexedRanges {
	let sorted = true;
	for (let i = 1; i < ranges.length; i++) {
		if (ranges[i]!.start < ranges[i - 1]!.start) {
			sorted = false;
			break;
		}
	}
	const list = sorted ? ranges : ranges.toSorted((a, b) => a.start - b.start);
	const maxEnds = new Array<number>(list.length);
	let maxEnd = Number.NEGATIVE_INFINITY;
	for (let i = 0; i < list.length; i++) {
		const end = list[i]!.end;
		if (end > maxEnd) maxEnd = end;
		maxEnds[i] = maxEnd;
	}
	return { ranges: list, maxEnds };
}

function firstMaxEndAfter(maxEnds: readonly number[], value: number): number {
	let lo = 0;
	let hi = maxEnds.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (maxEnds[mid]! <= value) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function wordOverlapsSpan(indexed: IndexedWords, start: number, end: number): boolean {
	for (let i = firstMaxEndAfter(indexed.maxEnds, start); i < indexed.words.length; i++) {
		const word = indexed.words[i]!;
		if (word.startSeconds >= end) break;
		if (word.endSeconds > start) return true;
	}
	return false;
}

function findMidWordHit(
	indexed: IndexedWords,
	moment: number,
	margin: number
): TranscriptWord | undefined {
	for (let i = firstMaxEndAfter(indexed.maxEnds, moment + margin); i < indexed.words.length; i++) {
		const word = indexed.words[i]!;
		if (word.startSeconds + margin >= moment) break;
		if (moment < word.endSeconds - margin) return word;
	}
	return undefined;
}

const SOURCE_CONTINUITY_TOLERANCE_FRAMES = 2;
const PAUSE_FILLER_WORD_MARGIN_SECONDS = 0.06;

function sourceContinuous(left: TimelineItem, right: TimelineItem): boolean {
	if (Boolean(left.isReversed) !== Boolean(right.isReversed)) return false;
	if (left.sourceEnd === undefined || right.sourceStart === undefined) return false;
	return Math.abs(right.sourceStart - left.sourceEnd) <= SOURCE_CONTINUITY_TOLERANCE_FRAMES;
}

function continuesSameRecording(
	item: TimelineItem,
	prev: TimelineItem | undefined,
	next: TimelineItem | undefined
): boolean {
	if (prev && sourceContinuous(prev, item)) return true;
	if (next && sourceContinuous(item, next)) return true;
	return false;
}

/**
 * A clip inserted by `speech.addPauses` sits between two clips of the same
 * recording with no words and either bridges a clean split, borrows quiet
 * footage from elsewhere, or sits padded away from neighbouring words.
 */
function isIntentionalPauseFiller(
	item: TimelineItem,
	span: { start: number; end: number },
	prev: TimelineItem | undefined,
	next: TimelineItem | undefined,
	indexedWords: IndexedWords,
	minClipFrames: number
): boolean {
	if (!prev || !next || item.durationInFrames < minClipFrames) return false;
	if (sourceContinuous(prev, next)) return true;
	if (
		item.sourceStart !== undefined &&
		item.sourceEnd !== undefined &&
		prev.sourceEnd !== undefined &&
		next.sourceStart !== undefined &&
		(item.sourceStart < prev.sourceEnd - SOURCE_CONTINUITY_TOLERANCE_FRAMES ||
			item.sourceEnd > next.sourceStart + SOURCE_CONTINUITY_TOLERANCE_FRAMES)
	) {
		return true;
	}
	return !wordOverlapsSpan(
		indexedWords,
		span.start - PAUSE_FILLER_WORD_MARGIN_SECONDS,
		span.end + PAUSE_FILLER_WORD_MARGIN_SECONDS
	);
}

/** A piece of a cut recording between two cuts, or a cut and an end, without a word in it. */
function isWordlessLeftover(
	item: TimelineItem,
	fps: number,
	wordsIndexByMedia: ReadonlyMap<string, IndexedWords>,
	prev: TimelineItem | undefined,
	next: TimelineItem | undefined,
	minClipFrames: number
): boolean {
	if (!prev && !next) return false;
	const indexed = item.mediaId ? wordsIndexByMedia.get(item.mediaId) : undefined;
	const span = getItemSourceSpanSeconds(item, fps);
	if (!indexed || indexed.words.length === 0 || !span) return false;
	if (wordOverlapsSpan(indexed, span.start, span.end)) return false;
	if (isIntentionalPauseFiller(item, span, prev, next, indexed, minClipFrames)) return false;
	return true;
}

/** Run the selected quality checks over a sequence snapshot without mutating state. */
export function checkTimeline(input: TimelineCheckInput): TimelineCheckReport {
	const fps = Math.max(1, input.fps);
	const limits: Required<TimelineCheckLimits> = { ...DEFAULT_LIMITS, ...input.limits };
	const enabledChecks = new Set<TimelineCheckId>(input.checks ?? TIMELINE_CHECK_IDS);
	const checked = TIMELINE_CHECK_IDS.filter((id) => enabledChecks.has(id));
	const findings: TimelineCheckFinding[] = [];
	const skipped: TimelineCheckSkipped[] = [];
	const measurer = input.textMeasurer ?? createFallbackTextMeasurer();

	const effectiveTracks = effectiveMediaTracks(input.tracks);
	const trackMap = new Map(effectiveTracks.map((track) => [track.id, track]));
	const stacked = stackedMediaTracks(input.tracks);
	const trackOrderIndex = new Map(stacked.map((track, idx) => [track.id, idx]));
	const maskTrackIndex = buildShapeMaskTrackIndex(input.tracks);
	const badges = trackBadges(input.tracks);
	const soloActive = effectiveTracks.some((track) => track.solo);
	const itemById = new Map(input.items.map((item) => [item.id, item]));
	const visibleVideoTracks = stacked.filter(
		(track) => !isAudioTrack(track) && trackMap.get(track.id)?.visible !== false
	);
	const mainVideoTrack = visibleVideoTracks.at(-1);

	const isVisibleItem = (item: TimelineItem): boolean => {
		if (item.disabled) return false;
		const track = trackMap.get(item.trackId);
		return Boolean(track && track.visible !== false);
	};

	const canClose = (trackId: string, frame: number): boolean => {
		if (isTrackEffectivelyLocked(trackId, input.tracks)) return false;
		if (input.canCloseGap) return input.canCloseGap(trackId, frame);
		return true;
	};

	const wordsIndexByMedia = new Map<string, IndexedWords>();
	if (input.transcriptWordsByMedia) {
		for (const [mediaId, list] of input.transcriptWordsByMedia) {
			if (list.length > 0) wordsIndexByMedia.set(mediaId, buildIndexedWords(list));
		}
	}
	const silencesIndexByMedia = new Map<string, IndexedRanges>();
	if (input.sourceSilencesByMedia) {
		for (const [mediaId, list] of input.sourceSilencesByMedia) {
			if (list.length > 0) silencesIndexByMedia.set(mediaId, buildIndexedRanges(list));
		}
	}

	// Precompute immediately touching same-track same-media neighbours in O(N log N).
	const prevSameMediaById = new Map<string, TimelineItem>();
	const nextSameMediaById = new Map<string, TimelineItem>();
	if (enabledChecks.has('short_clips')) {
		const byTrackMedia = new Map<string, TimelineItem[]>();
		for (let i = 0; i < input.items.length; i++) {
			const item = input.items[i]!;
			if (!item.mediaId || item.disabled) continue;
			const key = `${item.trackId}\0${item.mediaId}`;
			const list = byTrackMedia.get(key);
			if (list) list.push(item);
			else byTrackMedia.set(key, [item]);
		}
		for (const list of byTrackMedia.values()) {
			if (list.length < 2) continue;
			list.sort((a, b) => a.from - b.from);
			for (let i = 0; i < list.length - 1; i++) {
				const left = list[i]!;
				const right = list[i + 1]!;
				if (left.from + left.durationInFrames === right.from) {
					nextSameMediaById.set(left.id, right);
					prevSameMediaById.set(right.id, left);
				}
			}
		}
	}

	const audibleClips = input.items.filter((item) =>
		isAudibleItem(item, trackMap, input.mediaEntries, soloActive)
	);
	const untranscribedAudibleCount = audibleClips.filter(
		(item) => Boolean(item.mediaId) && !input.transcriptWordsByMedia?.has(item.mediaId!)
	).length;
	const noTranscriptReason = (count: number) =>
		`${count} clip${count === 1 ? ' has' : 's have'} no transcript, run speech.transcribe first`;

	// 1. Gaps on the main video track
	if (enabledChecks.has('gaps') && mainVideoTrack) {
		const mainItems = input.items
			.filter(
				(item) => item.trackId === mainVideoTrack.id && !item.disabled && isAnyVisibleVisual(item)
			)
			.toSorted((a, b) => a.from - b.from);
		const trackLabel = badges.get(mainVideoTrack.id) ?? mainVideoTrack.name;
		for (let i = 0; i < mainItems.length - 1; i++) {
			const prev = mainItems[i]!;
			const next = mainItems[i + 1]!;
			const prevEnd = prev.from + prev.durationInFrames;
			const gapFrames = next.from - prevEnd;
			if (gapFrames >= limits.min_gap_frames) {
				const gapSec = (gapFrames / fps).toFixed(2);
				findings.push(
					makeFinding(
						fps,
						'gaps',
						prevEnd,
						[prev.id, next.id],
						{ kind: 'gaps', track: trackLabel, seconds: gapSec, frames: gapFrames },
						canClose(mainVideoTrack.id, prevEnd)
							? { command: 'gap.close', args: { frame: prevEnd, trackId: mainVideoTrack.id } }
							: undefined
					)
				);
			}
		}
	}

	// 2. Clips shorter than N frames, and leftovers of a cut recording in which nothing is said
	if (enabledChecks.has('short_clips')) {
		for (const item of input.items) {
			if (item.disabled || item.type === 'adjustment' || item.type === 'controller') continue;
			const prev = prevSameMediaById.get(item.id);
			const next = nextSameMediaById.get(item.id);
			// Skip clips that continue the same recording across a cut without jumping in source.
			if (continuesSameRecording(item, prev, next)) continue;
			const minFrames = isWordlessLeftover(
				item,
				fps,
				wordsIndexByMedia,
				prev,
				next,
				limits.min_clip_frames
			)
				? Math.max(limits.min_clip_frames, Math.round(fps / 2))
				: limits.min_clip_frames;
			if (item.durationInFrames < minFrames) {
				const locked = isTrackEffectivelyLocked(item.trackId, input.tracks);
				const onMainTrack = Boolean(mainVideoTrack && item.trackId === mainVideoTrack.id);
				findings.push(
					makeFinding(
						fps,
						'short_clips',
						item.from,
						[item.id],
						{
							kind: 'short_clips',
							label: item.label,
							frames: item.durationInFrames,
							minFrames
						},
						locked
							? undefined
							: onMainTrack
								? { command: 'clip.rippleDelete', args: { itemIds: [item.id] } }
								: { command: 'clip.delete', args: { itemIds: [item.id] } }
					)
				);
			}
		}
	}

	// 3. Overlapping text or opaque pictures covering at least 15% of real text area
	if (enabledChecks.has('text_overlap')) {
		interface TextRegion {
			item: TimelineItem;
			from: number;
			end: number;
			rect: Rect;
			area: number;
			order: number;
		}
		const textRegions: TextRegion[] = [];
		for (const item of input.items) {
			if (!isVisibleItem(item)) continue;
			if (item.type === 'text') {
				if (!item.timer && !itemText(item).trim()) continue;
				const rect = textContentRect(item, input.canvasWidth, input.canvasHeight, measurer);
				if (!rect) continue;
				const area = rectArea(rect);
				if (area <= 0) continue;
				textRegions.push({
					item,
					from: item.from,
					end: item.from + item.durationInFrames,
					rect,
					area,
					order: trackOrderIndex.get(item.trackId) ?? 0
				});
			} else if (item.type === 'subtitle') {
				const offset = captionTimelineOffset(item);
				const order = trackOrderIndex.get(item.trackId) ?? 0;
				const cues = item.cues ?? [];
				for (const cue of cues) {
					if (!cue.text.trim()) continue;
					const rect = textContentRect(
						item,
						input.canvasWidth,
						input.canvasHeight,
						measurer,
						cue.text
					);
					if (!rect) continue;
					const area = rectArea(rect);
					if (area <= 0) continue;
					textRegions.push({
						item,
						from: offset + cue.startFrame,
						end: offset + cue.endFrame,
						rect,
						area,
						order
					});
				}
			}
		}

		textRegions.sort((a, b) => a.from - b.from);
		const reportedTextPairs = new Set<string>();
		for (let i = 0; i < textRegions.length; i++) {
			const a = textRegions[i]!;
			for (let j = i + 1; j < textRegions.length; j++) {
				const b = textRegions[j]!;
				if (b.from >= a.end) break;
				if (a.item.id === b.item.id) continue;
				const overlapStart = Math.max(a.from, b.from);
				const overlapEnd = Math.min(a.end, b.end);
				if (overlapEnd <= overlapStart) continue;
				const overlapArea = rectIntersectionArea(a.rect, b.rect);
				if (
					overlapArea / a.area < MIN_TEXT_COVER_RATIO &&
					overlapArea / b.area < MIN_TEXT_COVER_RATIO
				) {
					continue;
				}
				const pairKey = [a.item.id, b.item.id].sort().join(':');
				if (reportedTextPairs.has(pairKey)) continue;
				reportedTextPairs.add(pairKey);

				const upper = a.order <= b.order ? a : b;
				const lower = a.order <= b.order ? b : a;
				let fix: TimelineCheckFix | undefined;
				if (
					upper.item.type === 'text' &&
					!isTrackEffectivelyLocked(upper.item.trackId, input.tracks)
				) {
					const height = upper.rect.bottom - upper.rect.top;
					const margin = Math.round(input.canvasHeight * 0.04);
					const aboveTop = lower.rect.top - margin - height;
					const belowTop = lower.rect.bottom + margin;
					const targetTop =
						aboveTop >= margin
							? aboveTop
							: belowTop + height <= input.canvasHeight - margin
								? belowTop
								: margin;
					const dy = targetTop - upper.rect.top;
					fix = {
						command: 'item.transform',
						args: {
							itemId: upper.item.id,
							transform: { y: Math.round((upper.item.transform?.y ?? 0) + dy) }
						}
					};
				}
				findings.push(
					makeFinding(
						fps,
						'text_overlap',
						overlapStart,
						[upper.item.id, lower.item.id],
						{ kind: 'text_overlap_pair', upper: upper.item.label, lower: lower.item.label },
						fix
					)
				);
			}
		}

		// Flag opaque, unmasked pictures stacked above a text/caption item covering >= 15% of its real area.
		if (textRegions.length > 0) {
			const pictureItems = input.items
				.filter((item) => isVisibleItem(item) && isOpaqueCoveringPicture(item))
				.toSorted((a, b) => a.from - b.from);
			const picMaxEnds = new Array<number>(pictureItems.length);
			let picMaxEnd = Number.NEGATIVE_INFINITY;
			for (let i = 0; i < pictureItems.length; i++) {
				const end = pictureItems[i]!.from + pictureItems[i]!.durationInFrames;
				if (end > picMaxEnd) picMaxEnd = end;
				picMaxEnds[i] = picMaxEnd;
			}
			const shapeMasks = input.items.filter(
				(item) => isVisibleItem(item) && item.type === 'shape' && item.isMask === true
			);
			const reportedCoverPairs = new Set<string>();
			for (const region of textRegions) {
				for (let p = firstMaxEndAfter(picMaxEnds, region.from); p < pictureItems.length; p++) {
					const pic = pictureItems[p]!;
					if (pic.from >= region.end) break;
					const picOrder = trackOrderIndex.get(pic.trackId) ?? 0;
					// Smaller order index means higher in the visual stack (draws on top).
					if (picOrder >= region.order) continue;
					const overlapStart = Math.max(region.from, pic.from);
					const overlapEnd = Math.min(region.end, pic.from + pic.durationInFrames);
					if (overlapEnd <= overlapStart) continue;

					if (shapeMasks.length > 0) {
						const activeMasks = shapeMasks.filter(
							(mask) => mask.from < overlapEnd && mask.from + mask.durationInFrames > overlapStart
						);
						if (
							activeMasks.length > 0 &&
							shapeMasksForTrack(activeMasks, pic.trackId, maskTrackIndex).length > 0
						) {
							continue;
						}
					}

					const picRect = pictureVisibleRect(
						pic,
						input.canvasWidth,
						input.canvasHeight,
						pic.mediaId ? input.mediaEntries.get(pic.mediaId)?.media : undefined
					);
					const overlapArea = rectIntersectionArea(region.rect, picRect);
					if (overlapArea / region.area < MIN_TEXT_COVER_RATIO) continue;

					const key = `${pic.id}:${region.item.id}`;
					if (reportedCoverPairs.has(key)) continue;
					reportedCoverPairs.add(key);
					findings.push(
						makeFinding(fps, 'text_overlap', overlapStart, [pic.id, region.item.id], {
							kind: 'text_covered',
							cover: pic.label,
							text: region.item.label
						})
					);
				}
			}
		}
	}

	// 4. Text outside the safe area (using real laid-out lines + text background)
	if (enabledChecks.has('text_safe_area')) {
		const portrait = isPortraitCanvas(input.canvasWidth, input.canvasHeight);
		const marginRatio = Math.max(0, Math.min(0.4, limits.safe_margin_percent / 100));
		const safeLeft = input.canvasWidth * marginRatio;
		const safeRight = input.canvasWidth * (1 - marginRatio);
		const safeTop = portrait ? input.canvasHeight * 0.1 : input.canvasHeight * marginRatio;
		const safeBottom = portrait
			? input.canvasHeight * 0.78
			: input.canvasHeight * (1 - marginRatio);
		const portraitActionZone: Rect = {
			left: input.canvasWidth * 0.86,
			top: input.canvasHeight * 0.45,
			right: input.canvasWidth,
			bottom: input.canvasHeight * 0.78
		};

		for (const item of input.items) {
			if (!isVisibleItem(item) || item.type !== 'text') continue;
			if (!item.timer && !itemText(item).trim()) continue;
			const rect = textContentRect(item, input.canvasWidth, input.canvasHeight, measurer);
			if (!rect) continue;
			const outsideMain =
				rect.left < safeLeft - 1 ||
				rect.right > safeRight + 1 ||
				rect.top < safeTop - 1 ||
				rect.bottom > safeBottom + 1;
			const hitsActions = portrait && rectsOverlap(rect, portraitActionZone);
			if (!outsideMain && !hitsActions) continue;

			const locked = isTrackEffectivelyLocked(item.trackId, input.tracks);
			const availRight = hitsActions ? portraitActionZone.left : safeRight;
			const contentWidth = rect.right - rect.left;
			const contentHeight = rect.bottom - rect.top;
			const fitsHorizontally = contentWidth <= availRight - safeLeft + 1;
			const fitsVertically = contentHeight <= safeBottom - safeTop + 1;

			let fix: TimelineCheckFix | undefined;
			if (!locked && fitsHorizontally && fitsVertically) {
				let dx = 0;
				if (rect.left < safeLeft) dx = Math.ceil(safeLeft - rect.left);
				else if (rect.right > availRight) dx = -Math.ceil(rect.right - availRight);
				let dy = 0;
				if (rect.top < safeTop) dy = Math.ceil(safeTop - rect.top);
				else if (rect.bottom > safeBottom) dy = -Math.ceil(rect.bottom - safeBottom);
				// Move only x/y so lines sit inside the safe area without narrowing the box or changing wrap.
				fix = {
					command: 'item.transform',
					args: {
						itemId: item.id,
						transform: {
							x: Math.round(item.transform?.x ?? 0) + dx,
							y: Math.round(item.transform?.y ?? 0) + dy
						}
					}
				};
			}

			findings.push(
				makeFinding(
					fps,
					'text_safe_area',
					item.from,
					[item.id],
					{ kind: 'text_safe_area', label: item.label },
					fix
				)
			);
		}
	}

	// 5. Text longer than it can be read (characters per second)
	if (enabledChecks.has('text_readability')) {
		for (const item of input.items) {
			if (!isVisibleItem(item)) continue;
			if (item.type === 'text' && !item.timer) {
				const text = itemText(item).replace(/\s+/g, ' ').trim();
				const durationSec = item.durationInFrames / fps;
				if (!text || durationSec <= 0) continue;
				const cps = text.length / durationSec;
				if (cps > limits.max_cps) {
					const neededFrames = Math.ceil((text.length / limits.max_cps) * fps);
					const targetEnd = item.from + neededFrames;
					const locked = isTrackEffectivelyLocked(item.trackId, input.tracks);
					const canExtend =
						!locked &&
						trackRangeIsOpen(
							input.items,
							item.trackId,
							item.from,
							neededFrames,
							item.type,
							new Set([item.id])
						);
					findings.push(
						makeFinding(
							fps,
							'text_readability',
							item.from,
							[item.id],
							{
								kind: 'text_readability_text',
								label: item.label,
								cps: Math.round(cps),
								maxCps: limits.max_cps
							},
							canExtend
								? {
										command: 'clip.trim',
										args: { itemId: item.id, edge: 'end', frame: targetEnd }
									}
								: undefined
						)
					);
				}
			} else if (item.type === 'subtitle' && item.cues) {
				const offset = captionTimelineOffset(item);
				for (const cue of item.cues) {
					const text = cue.text.replace(/\s+/g, ' ').trim();
					const durFrames = cue.endFrame - cue.startFrame;
					if (text.length <= 3 || durFrames <= 0) continue;
					const cps = text.length / (durFrames / fps);
					if (cps > limits.max_cps) {
						findings.push(
							makeFinding(fps, 'text_readability', offset + cue.startFrame, [item.id], {
								kind: 'text_readability_caption',
								text: text.slice(0, 36),
								cps: Math.round(cps),
								maxCps: limits.max_cps
							})
						);
					}
				}
			}
		}
	}

	// 6. Sound cut mid-word (only on transcribed clips; report untranscribed clips as skipped)
	if (enabledChecks.has('mid_word_cut')) {
		if (untranscribedAudibleCount > 0) {
			skipped.push({
				check: 'mid_word_cut',
				reason: noTranscriptReason(untranscribedAudibleCount),
				untranscribed_count: untranscribedAudibleCount
			});
		}
		if (wordsIndexByMedia.size > 0) {
			for (const item of audibleClips) {
				if (!item.mediaId) continue;
				const indexed = wordsIndexByMedia.get(item.mediaId);
				if (!indexed || indexed.words.length === 0) continue;
				const span = getItemSourceSpanSeconds(item, fps);
				if (!span) continue;
				const locked = isTrackEffectivelyLocked(item.trackId, input.tracks);

				// Written word times run on into the quiet beside a word. A cut there takes nothing.
				const midWord = (seconds: number) =>
					input.isQuietAt?.(item.mediaId!, seconds)
						? undefined
						: findMidWordHit(indexed, seconds, limits.mid_word_margin_seconds);

				const startHit = midWord(span.start);
				if (startHit) {
					const desiredFrame = sourceSecondsToTimelineFrame(item, startHit.startSeconds, fps);
					const safeFrame = desiredFrame !== null ? Math.max(0, Math.round(desiredFrame)) : null;
					const canFix =
						!locked &&
						safeFrame !== null &&
						safeFrame < item.from + item.durationInFrames &&
						trackRangeIsOpen(
							input.items,
							item.trackId,
							safeFrame,
							item.from + item.durationInFrames - safeFrame,
							item.type,
							new Set([item.id])
						);
					findings.push(
						makeFinding(
							fps,
							'mid_word_cut',
							item.from,
							[item.id],
							{ kind: 'mid_word_cut_start', label: item.label, word: startHit.text },
							canFix
								? {
										command: 'clip.trim',
										args: { itemId: item.id, edge: 'start', frame: safeFrame }
									}
								: undefined
						)
					);
				}

				const endHit = midWord(span.end);
				if (endHit) {
					const desiredFrame = sourceSecondsToTimelineFrame(item, endHit.endSeconds, fps);
					const safeFrame = desiredFrame !== null ? Math.max(0, Math.round(desiredFrame)) : null;
					const canFix =
						!locked &&
						safeFrame !== null &&
						safeFrame > item.from &&
						trackRangeIsOpen(
							input.items,
							item.trackId,
							item.from,
							safeFrame - item.from,
							item.type,
							new Set([item.id])
						);
					findings.push(
						makeFinding(
							fps,
							'mid_word_cut',
							item.from + item.durationInFrames,
							[item.id],
							{ kind: 'mid_word_cut_end', label: item.label, word: endHit.text },
							canFix
								? { command: 'clip.trim', args: { itemId: item.id, edge: 'end', frame: safeFrame } }
								: undefined
						)
					);
				}
			}
		}
	}

	// 7. Two speaking clips at the same time (only when both clips have overlapping transcript words)
	if (enabledChecks.has('overlapping_speech')) {
		if (untranscribedAudibleCount > 0) {
			skipped.push({
				check: 'overlapping_speech',
				reason: noTranscriptReason(untranscribedAudibleCount),
				untranscribed_count: untranscribedAudibleCount
			});
		}
		const wordsByItem = new Map<string, Array<[number, number]>>();
		if (input.transcriptWordsByMedia && input.transcriptWordsByMedia.size > 0) {
			const timelineWords = timelineTranscriptWords(
				audibleClips,
				new Map([...input.transcriptWordsByMedia.entries()].map(([id, list]) => [id, [...list]])),
				fps
			);
			for (const word of timelineWords) {
				const list = wordsByItem.get(word.sourceItemId) ?? [];
				list.push([word.timelineStartFrame, word.timelineEndFrame]);
				wordsByItem.set(word.sourceItemId, list);
			}
		}

		const transcribedSpeakingClips = audibleClips
			.filter((item) => {
				const words = wordsByItem.get(item.id);
				return Boolean(words && words.length > 0);
			})
			.toSorted((a, b) => a.from - b.from);

		for (let i = 0; i < transcribedSpeakingClips.length; i++) {
			const a = transcribedSpeakingClips[i]!;
			const aEnd = a.from + a.durationInFrames;
			const wordsA = wordsByItem.get(a.id)!;
			for (let j = i + 1; j < transcribedSpeakingClips.length; j++) {
				const b = transcribedSpeakingClips[j]!;
				if (b.from >= aEnd) break;
				if (a.linkedGroupId && a.linkedGroupId === b.linkedGroupId) continue;
				const overlapStart = Math.max(a.from, b.from);
				const overlapEnd = Math.min(aEnd, b.from + b.durationInFrames);
				if (overlapEnd <= overlapStart) continue;

				const wordsB = wordsByItem.get(b.id)!;
				let conflictFrame = -1;
				let conflictFrames = 0;
				let ia = 0;
				let ib = 0;
				while (ia < wordsA.length && ib < wordsB.length) {
					const [aStart, aWordEnd] = wordsA[ia]!;
					const [bStart, bWordEnd] = wordsB[ib]!;
					if (aWordEnd <= overlapStart) {
						ia++;
						continue;
					}
					if (bWordEnd <= overlapStart) {
						ib++;
						continue;
					}
					if (aStart >= overlapEnd || bStart >= overlapEnd) break;
					const s = Math.max(aStart, bStart);
					const e = Math.min(aWordEnd, bWordEnd);
					if (e > s) {
						conflictFrame = s;
						conflictFrames = e - s;
						break;
					}
					if (aWordEnd <= bWordEnd) ia++;
					else ib++;
				}
				if (conflictFrame < 0) continue;

				findings.push(
					makeFinding(fps, 'overlapping_speech', conflictFrame, [a.id, b.id], {
						kind: 'overlapping_speech',
						first: a.label,
						second: b.label,
						seconds: (conflictFrames / fps).toFixed(2)
					})
				);
			}
		}
	}

	// 8. Silent stretches
	if (enabledChecks.has('silent_stretches')) {
		const minSilenceFrames = Math.max(1, Math.round(limits.min_silence_seconds * fps));
		const totalEnd = input.items.reduce(
			(max, item) => (item.disabled ? max : Math.max(max, item.from + item.durationInFrames)),
			0
		);
		if (totalEnd > 0 && audibleClips.length > 0) {
			if (input.sourceSilencesByMedia) {
				const unmeasuredSilenceMedia = new Set(
					audibleClips
						.filter(
							(item) => Boolean(item.mediaId) && !input.sourceSilencesByMedia!.has(item.mediaId!)
						)
						.map((item) => item.mediaId!)
				);
				if (unmeasuredSilenceMedia.size > 0) {
					const count = unmeasuredSilenceMedia.size;
					skipped.push({
						check: 'silent_stretches',
						reason: `${count} file${count === 1 ? ' is' : 's are'} not measured yet, run audio_analyze or media_overview first`,
						untranscribed_count: 0
					});
				}
			}
			const coveredRanges: Array<[number, number]> = [];
			for (const item of audibleClips) {
				const lufs =
					item.audioLoudness?.measuredLufs ??
					(item.mediaId ? input.sourceLoudnessByMedia?.get(item.mediaId) : undefined);
				if (lufs !== undefined && lufs <= -60) continue;
				const indexedSilences = item.mediaId ? silencesIndexByMedia.get(item.mediaId) : undefined;
				if (!indexedSilences || indexedSilences.ranges.length === 0) {
					coveredRanges.push([item.from, item.from + item.durationInFrames]);
					continue;
				}
				const span = getItemSourceSpanSeconds(item, fps);
				if (!span) {
					coveredRanges.push([item.from, item.from + item.durationInFrames]);
					continue;
				}
				let cursor = item.from;
				const itemEnd = item.from + item.durationInFrames;
				const firstSilence = firstMaxEndAfter(indexedSilences.maxEnds, span.start);
				for (let s = firstSilence; s < indexedSilences.ranges.length; s++) {
					const quiet = indexedSilences.ranges[s]!;
					if (quiet.start >= span.end) break;
					if (quiet.end <= span.start) continue;
					const qStart = sourceSecondsToTimelineFrame(item, Math.max(span.start, quiet.start), fps);
					const qEnd = sourceSecondsToTimelineFrame(item, Math.min(span.end, quiet.end), fps);
					if (qStart === null || qEnd === null) continue;
					const lo = Math.max(item.from, Math.min(qStart, qEnd));
					const hi = Math.min(itemEnd, Math.max(qStart, qEnd));
					if (lo > cursor) coveredRanges.push([cursor, lo]);
					cursor = Math.max(cursor, hi);
				}
				if (cursor < itemEnd) coveredRanges.push([cursor, itemEnd]);
			}

			const merged = mergeFrameRanges(coveredRanges);
			const silentIntervals: Array<[number, number]> = [];
			let cursor = 0;
			for (const [start, end] of merged) {
				if (start > cursor) silentIntervals.push([cursor, start]);
				cursor = Math.max(cursor, end);
			}
			if (cursor < totalEnd) silentIntervals.push([cursor, totalEnd]);

			const qualifyingSilences = silentIntervals.filter(
				([start, end]) => end - start >= minSilenceFrames
			);
			if (qualifyingSilences.length > 0) {
				const activeSorted = input.items
					.filter((item) => !item.disabled)
					.toSorted((a, b) => a.from - b.from);
				const activeMaxEnds = new Array<number>(activeSorted.length);
				let maxItemEnd = Number.NEGATIVE_INFINITY;
				for (let i = 0; i < activeSorted.length; i++) {
					const end = activeSorted[i]!.from + activeSorted[i]!.durationInFrames;
					if (end > maxItemEnd) maxItemEnd = end;
					activeMaxEnds[i] = maxItemEnd;
				}
				for (const [start, end] of qualifyingSilences) {
					const relatedIds: string[] = [];
					let hasMainOverlap = false;
					for (let i = firstMaxEndAfter(activeMaxEnds, start); i < activeSorted.length; i++) {
						const item = activeSorted[i]!;
						if (item.from >= end) break;
						if (item.from + item.durationInFrames <= start) continue;
						relatedIds.push(item.id);
						if (mainVideoTrack && item.trackId === mainVideoTrack.id) hasMainOverlap = true;
					}
					const matchesMainGap =
						Boolean(mainVideoTrack) && !hasMainOverlap && canClose(mainVideoTrack!.id, start);
					findings.push(
						makeFinding(
							fps,
							'silent_stretches',
							start,
							relatedIds,
							{ kind: 'silent_stretches', seconds: ((end - start) / fps).toFixed(2) },
							matchesMainGap && mainVideoTrack
								? { command: 'gap.close', args: { frame: start, trackId: mainVideoTrack.id } }
								: undefined
						)
					);
				}
			}
		}
	}

	// 9. Volume jumps between neighbours
	if (enabledChecks.has('volume_jumps')) {
		const audibleByTrack = new Map<string, TimelineItem[]>();
		for (const item of audibleClips) {
			const list = audibleByTrack.get(item.trackId) ?? [];
			list.push(item);
			audibleByTrack.set(item.trackId, list);
		}
		const maxNeighborGapFrames = Math.round(fps);
		const unmeasuredLoudnessMedia = new Set<string>();
		for (const [trackId, clips] of audibleByTrack) {
			clips.sort((a, b) => a.from - b.from);
			const locked = isTrackEffectivelyLocked(trackId, input.tracks);
			for (let i = 0; i < clips.length - 1; i++) {
				const prev = clips[i]!;
				const next = clips[i + 1]!;
				if (next.from - (prev.from + prev.durationInFrames) > maxNeighborGapFrames) continue;
				const gainDbA = linearGainToDb(prev.volume ?? 1);
				const gainDbB = linearGainToDb(next.volume ?? 1);
				// Pieces of one recording share its level; only what the edit changed can jump.
				const sameRecording = prev.mediaId !== undefined && prev.mediaId === next.mediaId;
				const measuredA =
					prev.audioLoudness?.measuredLufs ??
					(prev.mediaId ? input.sourceLoudnessByMedia?.get(prev.mediaId) : undefined);
				const measuredB =
					next.audioLoudness?.measuredLufs ??
					(next.mediaId ? input.sourceLoudnessByMedia?.get(next.mediaId) : undefined);
				if (input.sourceLoudnessByMedia && !sameRecording) {
					if (measuredA === undefined && prev.mediaId) unmeasuredLoudnessMedia.add(prev.mediaId);
					if (measuredB === undefined && next.mediaId) unmeasuredLoudnessMedia.add(next.mediaId);
				}
				const bothMeasured = !sameRecording && measuredA !== undefined && measuredB !== undefined;
				const levelA = bothMeasured ? measuredA + gainDbA : gainDbA;
				const levelB = bothMeasured ? measuredB + gainDbB : gainDbB;
				const delta = levelB - levelA;
				if (Math.abs(delta) > limits.max_volume_jump_db) {
					const targetGain = Math.min(1, Math.max(0.01, dbToLinearGain(gainDbB - delta)));
					const roundedGain = Math.round(targetGain * 1000) / 1000;
					const sign = delta > 0 ? '+' : '';
					findings.push(
						makeFinding(
							fps,
							'volume_jumps',
							next.from,
							[prev.id, next.id],
							{
								kind: 'volume_jumps',
								deltaDb: `${sign}${delta.toFixed(1)}`,
								first: prev.label,
								second: next.label
							},
							locked
								? undefined
								: { command: 'audio.gain', args: { itemId: next.id, gain: roundedGain } }
						)
					);
				}
			}
		}
		if (input.sourceLoudnessByMedia && unmeasuredLoudnessMedia.size > 0) {
			const count = unmeasuredLoudnessMedia.size;
			skipped.push({
				check: 'volume_jumps',
				reason: `${count} file${count === 1 ? ' is' : 's are'} not measured yet, run audio_analyze or media_overview first`,
				untranscribed_count: 0
			});
		}
	}

	// 10. Captions out of time with their clip
	if (enabledChecks.has('caption_sync')) {
		for (const item of input.items) {
			if (item.disabled || item.type !== 'subtitle' || !item.captionSource) continue;
			const source = item.captionSource;
			const clip = itemById.get(source.clipId);
			if (!clip) {
				findings.push(
					makeFinding(fps, 'caption_sync', item.from, [item.id], {
						kind: 'caption_sync_missing_clip',
						label: item.label
					})
				);
				continue;
			}
			const drift = Math.abs(item.from - clip.from);
			const clipEnd = clip.from + clip.durationInFrames;
			const captionEnd = item.from + item.durationInFrames;
			let timingMismatch = false;
			if (source.type === 'transcript') {
				const timing = resolveTranscriptCaptionTiming(source, clip, fps);
				const clipSpan = getItemSourceSpanSeconds(clip, fps);
				if (
					clipSpan &&
					(Math.abs(timing.sourceStartSeconds - clipSpan.start) > 0.1 ||
						Math.abs(timing.playbackSpeed - (clip.speed ?? 1)) > 0.01 ||
						timing.isReversed !== Boolean(clip.isReversed))
				) {
					timingMismatch = true;
				}
			}
			const offset = captionTimelineOffset(item);
			const cueOutside = (item.cues ?? []).some(
				(cue) =>
					offset + cue.startFrame < clip.from - limits.max_caption_drift_frames ||
					offset + cue.endFrame > clipEnd + limits.max_caption_drift_frames
			);

			if (
				drift > limits.max_caption_drift_frames ||
				captionEnd > clipEnd + limits.max_caption_drift_frames ||
				timingMismatch ||
				cueOutside
			) {
				const locked = isTrackEffectivelyLocked(item.trackId, input.tracks);
				const canMove =
					!locked &&
					!timingMismatch &&
					drift > limits.max_caption_drift_frames &&
					item.durationInFrames <= clip.durationInFrames + limits.max_caption_drift_frames &&
					trackRangeIsOpen(
						input.items,
						item.trackId,
						clip.from,
						item.durationInFrames,
						item.type,
						new Set([item.id])
					);
				const details: TimelineCheckFindingDetails = timingMismatch
					? { kind: 'caption_sync_timing', label: item.label, clip: clip.label }
					: {
							kind: 'caption_sync_drift',
							label: item.label,
							clip: clip.label,
							seconds: (drift / fps).toFixed(2)
						};
				findings.push(
					makeFinding(
						fps,
						'caption_sync',
						item.from,
						[item.id, clip.id],
						details,
						canMove
							? {
									command: 'clip.move',
									args: { itemId: item.id, frame: clip.from, trackId: item.trackId }
								}
							: undefined
					)
				);
			}
		}
	}

	// 11. Clips past the end of their file
	if (enabledChecks.has('past_source_end')) {
		for (const item of input.items) {
			if (item.disabled || (item.type !== 'video' && item.type !== 'audio') || !item.mediaId) {
				continue;
			}
			const media = input.mediaEntries.get(item.mediaId)?.media;
			if (!media || media.duration <= 0) continue;
			const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : fps;
			const sourceStartSec = (item.sourceStart ?? 0) / sourceFps;
			const speed = item.speed && item.speed > 0 ? item.speed : 1;
			const playedEndSec = sourceStartSec + (item.durationInFrames / fps) * speed;
			const recordedEndSec =
				item.sourceEnd !== undefined ? item.sourceEnd / sourceFps : playedEndSec;
			const maxEndSec = Math.max(playedEndSec, recordedEndSec);
			if (maxEndSec > media.duration + 0.05) {
				const maxFrames = Math.floor(((media.duration - sourceStartSec) / speed) * fps);
				const locked = isTrackEffectivelyLocked(item.trackId, input.tracks);
				findings.push(
					makeFinding(
						fps,
						'past_source_end',
						item.from + item.durationInFrames,
						[item.id],
						{
							kind: 'past_source_end',
							label: item.label,
							endSeconds: maxEndSec.toFixed(2),
							fileName: media.fileName,
							fileSeconds: media.duration.toFixed(2)
						},
						!locked && maxFrames >= 1
							? {
									command: 'clip.trim',
									args: { itemId: item.id, edge: 'end', frame: item.from + maxFrames }
								}
							: undefined
					)
				);
			}
		}
	}

	// 12. Missing or offline media
	if (enabledChecks.has('missing_media')) {
		for (const item of input.items) {
			if (item.disabled || !item.mediaId) continue;
			if (
				item.type !== 'video' &&
				item.type !== 'audio' &&
				item.type !== 'image' &&
				item.type !== 'lottie'
			) {
				continue;
			}
			const entry = input.mediaEntries.get(item.mediaId);
			const isOffline =
				!entry || entry.status === 'failed' || Boolean(input.offlineMediaIds?.has(item.mediaId));
			if (isOffline) {
				findings.push(
					makeFinding(fps, 'missing_media', item.from, [item.id], {
						kind: 'missing_media',
						label: item.label
					})
				);
			}
		}
	}

	// 13. Very low resolution enlarged above 150 percent (no automatic fix: shrinking leaves black bars)
	if (enabledChecks.has('upscaled_media')) {
		for (const item of input.items) {
			if (!isVisibleItem(item) || (item.type !== 'video' && item.type !== 'image')) continue;
			const media = item.mediaId ? input.mediaEntries.get(item.mediaId)?.media : undefined;
			const sourceWidth = item.sourceWidth ?? media?.width;
			const sourceHeight = item.sourceHeight ?? media?.height;
			if (!sourceWidth || !sourceHeight || sourceWidth <= 0 || sourceHeight <= 0) continue;

			const geometry = mediaDrawGeometry(
				item,
				sourceWidth,
				sourceHeight,
				input.canvasWidth,
				input.canvasHeight
			);
			const renderedW = geometry.mediaRect.width * Math.abs(item.transform?.scaleX ?? 1);
			const renderedH = geometry.mediaRect.height * Math.abs(item.transform?.scaleY ?? 1);
			const scalePercent = Math.max(renderedW / sourceWidth, renderedH / sourceHeight) * 100;
			if (scalePercent > limits.max_scale_percent + 0.5) {
				findings.push(
					makeFinding(fps, 'upscaled_media', item.from, [item.id], {
						kind: 'upscaled_media',
						label: item.label,
						width: sourceWidth,
						height: sourceHeight,
						percent: Math.round(scalePercent),
						maxPercent: limits.max_scale_percent
					})
				);
			}
		}
	}

	// 14. Black frames at the start or end
	if (enabledChecks.has('black_frames')) {
		const visibleVisuals = input.items.filter(
			(item) => isVisibleItem(item) && isAnyVisibleVisual(item)
		);
		const totalEnd = input.items.reduce(
			(max, item) => (item.disabled ? max : Math.max(max, item.from + item.durationInFrames)),
			0
		);
		if (visibleVisuals.length > 0 && totalEnd > 0) {
			const firstVisualStart = Math.min(...visibleVisuals.map((item) => item.from));
			const lastVisualEnd = Math.max(
				...visibleVisuals.map((item) => item.from + item.durationInFrames)
			);

			const isOpaqueBlackCover = (item: TimelineItem): boolean => {
				if ((item.transform?.opacity ?? 1) <= 0.01) return true;
				if (
					item.type === 'shape' &&
					item.fillEnabled !== false &&
					item.fillColor &&
					BLACK_HEX.test(item.fillColor)
				) {
					return true;
				}
				return false;
			};

			if (firstVisualStart > 0) {
				const canFixStart = Boolean(mainVideoTrack && canClose(mainVideoTrack.id, 0));
				findings.push(
					makeFinding(
						fps,
						'black_frames',
						0,
						[],
						{
							kind: 'black_frames_start_gap',
							frames: firstVisualStart,
							seconds: (firstVisualStart / fps).toFixed(2)
						},
						canFixStart && mainVideoTrack
							? { command: 'gap.close', args: { frame: 0, trackId: mainVideoTrack.id } }
							: undefined
					)
				);
			} else {
				const atStart = visibleVisuals.filter(
					(item) => item.from <= 0 && item.from + item.durationInFrames > 0
				);
				if (atStart.length > 0 && atStart.every(isOpaqueBlackCover)) {
					findings.push(
						makeFinding(
							fps,
							'black_frames',
							0,
							atStart.map((item) => item.id),
							{ kind: 'black_frames_start' }
						)
					);
				}
			}

			if (lastVisualEnd < totalEnd) {
				const tailFrames = totalEnd - lastVisualEnd;
				const audioTail = findAudioTail(input.items, input.tracks, fps);
				findings.push(
					makeFinding(
						fps,
						'black_frames',
						lastVisualEnd,
						audioTail?.itemIds ?? [],
						{
							kind: 'black_frames_end_tail',
							frames: tailFrames,
							seconds: (tailFrames / fps).toFixed(2)
						},
						audioTail ? { command: 'audio.trimToPicture', args: {} } : undefined
					)
				);
			} else {
				const lastFrame = Math.max(0, lastVisualEnd - 1);
				const atEnd = visibleVisuals.filter(
					(item) => item.from <= lastFrame && item.from + item.durationInFrames > lastFrame
				);
				if (atEnd.length > 0 && atEnd.every(isOpaqueBlackCover)) {
					findings.push(
						makeFinding(
							fps,
							'black_frames',
							lastFrame,
							atEnd.map((item) => item.id),
							{ kind: 'black_frames_end' }
						)
					);
				}
			}

			if (input.clipBlackEdgesByItem) {
				let unmeasuredBlackClips = 0;
				for (const item of visibleVisuals) {
					if (item.type !== 'video' || !item.mediaId) continue;
					const edges = input.clipBlackEdgesByItem.get(item.id);
					if (!edges) {
						unmeasuredBlackClips++;
						continue;
					}
					if (edges.start) {
						findings.push(
							makeFinding(fps, 'black_frames', item.from, [item.id], {
								kind: 'black_frames_clip_start',
								label: item.label
							})
						);
					}
					if (edges.end) {
						findings.push(
							makeFinding(
								fps,
								'black_frames',
								Math.max(item.from, item.from + item.durationInFrames - 1),
								[item.id],
								{
									kind: 'black_frames_clip_end',
									label: item.label
								}
							)
						);
					}
				}
				if (unmeasuredBlackClips > 0) {
					skipped.push({
						check: 'black_frames',
						reason: `${unmeasuredBlackClips} clip${unmeasuredBlackClips === 1 ? ' was' : 's were'} not checked for black frames yet, check again to continue`,
						untranscribed_count: 0
					});
				}
			}
		}
	}

	findings.sort((left, right) => left.frame - right.frame || left.check.localeCompare(right.check));
	return {
		checked,
		count: findings.length,
		findings,
		skipped
	};
}
