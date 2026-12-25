/*
 * Read-only timeline quality diagnostics shared by `timeline.check` and the
 * "Check video" menu next to Export. Every finding carries a time, item ids,
 * one plain sentence and, when a safe automatic fix exists, the exact editor
 * command and arguments to run.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { dbToLinearGain, linearGainToDb } from '../media/clip-fades';
import type { MediaPoolEntry } from '../media/pool.svelte';
import { formatTimelinePreviewTimecode } from '../preview/timeline-preview-scrub';
import type { TimelineItem, TimelineTrack } from '../project/types';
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
import { getTextItemSpans } from '../typography/text-item-spans';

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
	| {
			command: 'item.transform';
			args: {
				itemId: string;
				transform: { x?: number; y?: number; width?: number; height?: number };
			};
	  }
	| { command: 'clip.trim'; args: { itemId: string; edge: 'start' | 'end'; frame: number } }
	| { command: 'audio.gain'; args: { itemId: string; gain: number } }
	| { command: 'clip.move'; args: { itemId: string; frame: number; trackId: string } }
	| { command: 'audio.trimToPicture'; args: Record<string, never> };

export interface TimelineCheckFinding {
	check: TimelineCheckId;
	frame: number;
	time_seconds: number;
	timecode: string;
	item_ids: string[];
	message: string;
	fix?: TimelineCheckFix;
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
	checks?: readonly TimelineCheckId[];
	limits?: TimelineCheckLimits;
	/** Optional pixel brightness probes (0..255) for start and end video frames. */
	edgeLuminance?: { start?: number | null; end?: number | null };
	canCloseGap?: (trackId: string, frame: number) => boolean;
}

export interface TimelineCheckReport {
	checked: TimelineCheckId[];
	count: number;
	findings: TimelineCheckFinding[];
}

interface SafeAreaTransformPatch {
	x: number;
	y: number;
	width?: number;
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

function roundSec(frames: number, fps: number): number {
	return Math.round((frames / Math.max(1, fps)) * 1000) / 1000;
}

function makeFinding(
	fps: number,
	check: TimelineCheckId,
	frame: number,
	itemIds: string[],
	message: string,
	fix?: TimelineCheckFix
): TimelineCheckFinding {
	const safeFrame = Math.max(0, Math.round(frame));
	const finding: TimelineCheckFinding = {
		check,
		frame: safeFrame,
		time_seconds: roundSec(safeFrame, fps),
		timecode: formatTimelinePreviewTimecode(safeFrame, fps),
		item_ids: itemIds,
		message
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

function itemRect(
	item: TimelineItem,
	canvasWidth: number,
	canvasHeight: number,
	media?: MediaMetadata
): Rect {
	const transform = item.transform;
	const scaleX = Math.abs(transform?.scaleX ?? 1);
	const scaleY = Math.abs(transform?.scaleY ?? 1);
	let width = transform?.width;
	let height = transform?.height;

	if (width === undefined || height === undefined) {
		if (item.type === 'text') {
			const fontSize = item.fontSize ?? Math.round(canvasHeight * 0.06);
			const lines = itemText(item).split('\n');
			const maxChars = Math.max(1, ...lines.map((line) => line.length));
			width = width ?? Math.min(canvasWidth * 0.9, Math.round(maxChars * fontSize * 0.58));
			height = height ?? Math.round(lines.length * fontSize * (item.lineHeight ?? 1.3));
		} else if (item.type === 'subtitle') {
			width = width ?? Math.round(canvasWidth * 0.8);
			height = height ?? Math.round(canvasHeight * 0.12);
		} else {
			width = width ?? item.sourceWidth ?? media?.width ?? canvasWidth;
			height = height ?? item.sourceHeight ?? media?.height ?? canvasHeight;
		}
	}

	const renderedW = width * scaleX;
	const renderedH = height * scaleY;
	const defaultY = item.type === 'subtitle' ? Math.round(canvasHeight * 0.34) : 0;
	const centerX = canvasWidth / 2 + (transform?.x ?? 0);
	const centerY = canvasHeight / 2 + (transform?.y ?? defaultY);
	return {
		left: centerX - renderedW / 2,
		top: centerY - renderedH / 2,
		right: centerX + renderedW / 2,
		bottom: centerY + renderedH / 2
	};
}

function rectsOverlap(a: Rect, b: Rect): boolean {
	return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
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

/** Run the selected quality checks over a sequence snapshot without mutating state. */
export function checkTimeline(input: TimelineCheckInput): TimelineCheckReport {
	const fps = Math.max(1, input.fps);
	const limits: Required<TimelineCheckLimits> = { ...DEFAULT_LIMITS, ...input.limits };
	const enabledChecks = new Set<TimelineCheckId>(input.checks ?? TIMELINE_CHECK_IDS);
	const checked = TIMELINE_CHECK_IDS.filter((id) => enabledChecks.has(id));
	const findings: TimelineCheckFinding[] = [];

	const effectiveTracks = effectiveMediaTracks(input.tracks);
	const trackMap = new Map(effectiveTracks.map((track) => [track.id, track]));
	const stacked = stackedMediaTracks(input.tracks);
	const trackOrderIndex = new Map(stacked.map((track, idx) => [track.id, idx]));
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
						`Gap of ${gapSec}s (${gapFrames} frames) on ${trackLabel}.`,
						canClose(mainVideoTrack.id, prevEnd)
							? { command: 'gap.close', args: { frame: prevEnd, trackId: mainVideoTrack.id } }
							: undefined
					)
				);
			}
		}
	}

	// 2. Clips shorter than N frames
	if (enabledChecks.has('short_clips')) {
		for (const item of input.items) {
			if (item.disabled || item.type === 'adjustment' || item.type === 'controller') continue;
			if (item.durationInFrames < limits.min_clip_frames) {
				const locked = isTrackEffectivelyLocked(item.trackId, input.tracks);
				findings.push(
					makeFinding(
						fps,
						'short_clips',
						item.from,
						[item.id],
						`Clip "${item.label}" is ${item.durationInFrames} frame${item.durationInFrames === 1 ? '' : 's'} long (minimum ${limits.min_clip_frames}).`,
						locked ? undefined : { command: 'clip.delete', args: { itemIds: [item.id] } }
					)
				);
			}
		}
	}

	// 3. Picture under text that sits on other text (and overlapping text/caption layers or pictures covering text)
	if (enabledChecks.has('text_overlap')) {
		interface TextRegion {
			item: TimelineItem;
			from: number;
			end: number;
			rect: Rect;
			order: number;
		}
		const textRegions: TextRegion[] = [];
		for (const item of input.items) {
			if (!isVisibleItem(item)) continue;
			if (item.type === 'text') {
				if (!item.timer && !itemText(item).trim()) continue;
				textRegions.push({
					item,
					from: item.from,
					end: item.from + item.durationInFrames,
					rect: itemRect(item, input.canvasWidth, input.canvasHeight),
					order: trackOrderIndex.get(item.trackId) ?? 0
				});
			} else if (item.type === 'subtitle') {
				const offset = captionTimelineOffset(item);
				const rect = itemRect(item, input.canvasWidth, input.canvasHeight);
				const order = trackOrderIndex.get(item.trackId) ?? 0;
				const cues = item.cues ?? [];
				if (cues.length === 0) {
					textRegions.push({
						item,
						from: item.from,
						end: item.from + item.durationInFrames,
						rect,
						order
					});
				} else {
					for (const cue of cues) {
						if (!cue.text.trim()) continue;
						textRegions.push({
							item,
							from: offset + cue.startFrame,
							end: offset + cue.endFrame,
							rect,
							order
						});
					}
				}
			}
		}

		const reportedTextPairs = new Set<string>();
		for (let i = 0; i < textRegions.length; i++) {
			const a = textRegions[i]!;
			for (let j = i + 1; j < textRegions.length; j++) {
				const b = textRegions[j]!;
				if (a.item.id === b.item.id) continue;
				const overlapStart = Math.max(a.from, b.from);
				const overlapEnd = Math.min(a.end, b.end);
				if (overlapEnd <= overlapStart) continue;
				if (!rectsOverlap(a.rect, b.rect)) continue;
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
					const targetY = Math.round(targetTop + height / 2 - input.canvasHeight / 2);
					fix = {
						command: 'item.transform',
						args: { itemId: upper.item.id, transform: { y: targetY } }
					};
				}
				findings.push(
					makeFinding(
						fps,
						'text_overlap',
						overlapStart,
						[upper.item.id, lower.item.id],
						`Text "${upper.item.label}" overlaps "${lower.item.label}" on screen.`,
						fix
					)
				);
			}
		}

		// Also flag opaque visual pictures stacked above a text/caption item covering it.
		const pictureItems = input.items.filter(
			(item) =>
				isVisibleItem(item) &&
				isVisualPicture(item) &&
				!item.isMask &&
				(item.transform?.opacity ?? 1) > 0.1
		);
		const reportedCoverPairs = new Set<string>();
		for (const region of textRegions) {
			for (const pic of pictureItems) {
				const picOrder = trackOrderIndex.get(pic.trackId) ?? 0;
				// Smaller order index means higher in the visual stack (draws on top).
				if (picOrder >= region.order) continue;
				const overlapStart = Math.max(region.from, pic.from);
				const overlapEnd = Math.min(region.end, pic.from + pic.durationInFrames);
				if (overlapEnd <= overlapStart) continue;
				const picRect = itemRect(
					pic,
					input.canvasWidth,
					input.canvasHeight,
					pic.mediaId ? input.mediaEntries.get(pic.mediaId)?.media : undefined
				);
				if (!rectsOverlap(region.rect, picRect)) continue;
				const key = `${pic.id}:${region.item.id}`;
				if (reportedCoverPairs.has(key)) continue;
				reportedCoverPairs.add(key);
				findings.push(
					makeFinding(
						fps,
						'text_overlap',
						overlapStart,
						[pic.id, region.item.id],
						`"${pic.label}" sits above text "${region.item.label}" and covers it.`
					)
				);
			}
		}
	}

	// 4. Text outside the safe area
	if (enabledChecks.has('text_safe_area')) {
		const portrait = isPortraitCanvas(input.canvasWidth, input.canvasHeight);
		const marginRatio = Math.max(0, Math.min(0.4, limits.safe_margin_percent / 100));
		const safeLeft = input.canvasWidth * marginRatio;
		const safeRight = portrait
			? input.canvasWidth * (1 - marginRatio)
			: input.canvasWidth * (1 - marginRatio);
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
			const rect = itemRect(item, input.canvasWidth, input.canvasHeight);
			const outsideMain =
				rect.left < safeLeft - 1 ||
				rect.right > safeRight + 1 ||
				rect.top < safeTop - 1 ||
				rect.bottom > safeBottom + 1;
			const hitsActions = portrait && rectsOverlap(rect, portraitActionZone);
			if (!outsideMain && !hitsActions) continue;

			const locked = isTrackEffectivelyLocked(item.trackId, input.tracks);
			const availRight = hitsActions ? portraitActionZone.left : safeRight;
			const maxW = Math.max(40, availRight - safeLeft);
			const maxH = Math.max(20, safeBottom - safeTop);
			const nextW = Math.min(rect.right - rect.left, maxW);
			const nextH = Math.min(rect.bottom - rect.top, maxH);
			const centerX = Math.min(
				availRight - nextW / 2,
				Math.max(safeLeft + nextW / 2, (rect.left + rect.right) / 2)
			);
			const centerY = Math.min(
				safeBottom - nextH / 2,
				Math.max(safeTop + nextH / 2, (rect.top + rect.bottom) / 2)
			);
			const transformPatch: SafeAreaTransformPatch = {
				x: Math.round(centerX - input.canvasWidth / 2),
				y: Math.round(centerY - input.canvasHeight / 2)
			};
			if (nextW < rect.right - rect.left - 1) transformPatch.width = Math.round(nextW);

			findings.push(
				makeFinding(
					fps,
					'text_safe_area',
					item.from,
					[item.id],
					`Text "${item.label}" sits outside the safe area.`,
					locked
						? undefined
						: {
								command: 'item.transform',
								args: { itemId: item.id, transform: transformPatch }
							}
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
							`Text "${item.label}" reads at ${Math.round(cps)} characters per second (limit ${limits.max_cps}).`,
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
							makeFinding(
								fps,
								'text_readability',
								offset + cue.startFrame,
								[item.id],
								`Caption "${text.slice(0, 36)}" reads at ${Math.round(cps)} characters per second (limit ${limits.max_cps}).`
							)
						);
					}
				}
			}
		}
	}

	// 6. Sound cut mid-word (when a transcript exists)
	if (enabledChecks.has('mid_word_cut') && input.transcriptWordsByMedia) {
		for (const item of input.items) {
			if (!isAudibleItem(item, trackMap, input.mediaEntries, soloActive) || !item.mediaId) continue;
			const words = input.transcriptWordsByMedia.get(item.mediaId);
			if (!words || words.length === 0) continue;
			const span = getItemSourceSpanSeconds(item, fps);
			if (!span) continue;
			const locked = isTrackEffectivelyLocked(item.trackId, input.tracks);

			const startHit = words.find(
				(word) =>
					word.startSeconds + limits.mid_word_margin_seconds < span.start &&
					span.start < word.endSeconds - limits.mid_word_margin_seconds
			);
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
						`Clip "${item.label}" starts mid-word on "${startHit.text}".`,
						canFix
							? { command: 'clip.trim', args: { itemId: item.id, edge: 'start', frame: safeFrame } }
							: undefined
					)
				);
			}

			const endHit = words.find(
				(word) =>
					word.startSeconds + limits.mid_word_margin_seconds < span.end &&
					span.end < word.endSeconds - limits.mid_word_margin_seconds
			);
			if (endHit) {
				const desiredFrame = sourceSecondsToTimelineFrame(item, endHit.endSeconds, fps);
				const safeFrame = desiredFrame !== null ? Math.round(desiredFrame) : null;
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
						`Clip "${item.label}" ends mid-word on "${endHit.text}".`,
						canFix
							? { command: 'clip.trim', args: { itemId: item.id, edge: 'end', frame: safeFrame } }
							: undefined
					)
				);
			}
		}
	}

	// 7. Two speaking clips at the same time
	if (enabledChecks.has('overlapping_speech')) {
		const audibleItems = input.items.filter((item) =>
			isAudibleItem(item, trackMap, input.mediaEntries, soloActive)
		);
		const wordsByItem = new Map<string, Array<[number, number]>>();
		if (input.transcriptWordsByMedia && input.transcriptWordsByMedia.size > 0) {
			const timelineWords = timelineTranscriptWords(
				audibleItems,
				new Map([...input.transcriptWordsByMedia.entries()].map(([id, list]) => [id, [...list]])),
				fps
			);
			for (const word of timelineWords) {
				const list = wordsByItem.get(word.sourceItemId) ?? [];
				list.push([word.timelineStartFrame, word.timelineEndFrame]);
				wordsByItem.set(word.sourceItemId, list);
			}
		}

		const isLikelySpeech = (item: TimelineItem): boolean => {
			if (wordsByItem.has(item.id)) return true;
			if (item.audioEnhanceVoice) return true;
			const media = item.mediaId ? input.mediaEntries.get(item.mediaId)?.media : undefined;
			if (media?.tags.includes('voiceover') || media?.tags.includes('recording')) return true;
			if (media?.capture) return true;
			return item.type === 'video';
		};

		const speakingClips = audibleItems.filter(isLikelySpeech);
		for (let i = 0; i < speakingClips.length; i++) {
			const a = speakingClips[i]!;
			for (let j = i + 1; j < speakingClips.length; j++) {
				const b = speakingClips[j]!;
				if (a.linkedGroupId && a.linkedGroupId === b.linkedGroupId) continue;
				const overlapStart = Math.max(a.from, b.from);
				const overlapEnd = Math.min(a.from + a.durationInFrames, b.from + b.durationInFrames);
				if (overlapEnd <= overlapStart) continue;

				const wordsA = wordsByItem.get(a.id);
				const wordsB = wordsByItem.get(b.id);
				let conflictFrame = overlapStart;
				let conflictFrames = overlapEnd - overlapStart;

				if (wordsA && wordsB) {
					let foundWordOverlap = false;
					for (const [aStart, aEnd] of wordsA) {
						if (aEnd <= overlapStart || aStart >= overlapEnd) continue;
						for (const [bStart, bEnd] of wordsB) {
							const s = Math.max(aStart, bStart);
							const e = Math.min(aEnd, bEnd);
							if (e > s) {
								conflictFrame = s;
								conflictFrames = e - s;
								foundWordOverlap = true;
								break;
							}
						}
						if (foundWordOverlap) break;
					}
					if (!foundWordOverlap) continue;
				} else if (conflictFrames < 2) {
					continue;
				}

				findings.push(
					makeFinding(
						fps,
						'overlapping_speech',
						conflictFrame,
						[a.id, b.id],
						`Two speaking clips ("${a.label}" and "${b.label}") overlap for ${(conflictFrames / fps).toFixed(2)}s.`
					)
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
		const audibleItems = input.items.filter((item) =>
			isAudibleItem(item, trackMap, input.mediaEntries, soloActive)
		);
		if (totalEnd > 0 && audibleItems.length > 0) {
			const coveredRanges: Array<[number, number]> = [];
			for (const item of audibleItems) {
				const lufs = item.audioLoudness?.measuredLufs;
				if (lufs !== undefined && lufs <= -60) continue;
				const silences = item.mediaId ? input.sourceSilencesByMedia?.get(item.mediaId) : undefined;
				if (!silences || silences.length === 0) {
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
				for (const quiet of silences) {
					if (quiet.end <= span.start || quiet.start >= span.end) continue;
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

			for (const [start, end] of silentIntervals) {
				if (end - start < minSilenceFrames) continue;
				const relatedIds = input.items
					.filter(
						(item) => !item.disabled && item.from < end && item.from + item.durationInFrames > start
					)
					.map((item) => item.id);
				const canFixGap = Boolean(mainVideoTrack && canClose(mainVideoTrack.id, start));
				const matchesMainGap =
					canFixGap &&
					mainVideoTrack &&
					!input.items.some(
						(item) =>
							item.trackId === mainVideoTrack.id &&
							!item.disabled &&
							item.from < end &&
							item.from + item.durationInFrames > start
					);
				findings.push(
					makeFinding(
						fps,
						'silent_stretches',
						start,
						relatedIds,
						`Silent stretch of ${((end - start) / fps).toFixed(2)}s.`,
						matchesMainGap && mainVideoTrack
							? { command: 'gap.close', args: { frame: start, trackId: mainVideoTrack.id } }
							: undefined
					)
				);
			}
		}
	}

	// 9. Volume jumps between neighbours
	if (enabledChecks.has('volume_jumps')) {
		const audibleByTrack = new Map<string, TimelineItem[]>();
		for (const item of input.items) {
			if (!isAudibleItem(item, trackMap, input.mediaEntries, soloActive)) continue;
			const list = audibleByTrack.get(item.trackId) ?? [];
			list.push(item);
			audibleByTrack.set(item.trackId, list);
		}
		const maxNeighborGapFrames = Math.round(fps);
		for (const [trackId, clips] of audibleByTrack) {
			clips.sort((a, b) => a.from - b.from);
			const locked = isTrackEffectivelyLocked(trackId, input.tracks);
			for (let i = 0; i < clips.length - 1; i++) {
				const prev = clips[i]!;
				const next = clips[i + 1]!;
				if (next.from - (prev.from + prev.durationInFrames) > maxNeighborGapFrames) continue;
				const gainDbA = linearGainToDb(prev.volume ?? 1);
				const gainDbB = linearGainToDb(next.volume ?? 1);
				const bothMeasured =
					prev.audioLoudness?.measuredLufs !== undefined &&
					next.audioLoudness?.measuredLufs !== undefined;
				const levelA = bothMeasured ? prev.audioLoudness!.measuredLufs! + gainDbA : gainDbA;
				const levelB = bothMeasured ? next.audioLoudness!.measuredLufs! + gainDbB : gainDbB;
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
							`Volume jumps by ${sign}${delta.toFixed(1)} dB between "${prev.label}" and "${next.label}".`,
							locked
								? undefined
								: { command: 'audio.gain', args: { itemId: next.id, gain: roundedGain } }
						)
					);
				}
			}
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
					makeFinding(
						fps,
						'caption_sync',
						item.from,
						[item.id],
						`Captions "${item.label}" belong to a clip that is no longer on the timeline.`
					)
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
				const detail = timingMismatch
					? `Captions "${item.label}" do not match the speed or trim of "${clip.label}".`
					: `Captions "${item.label}" are out of sync with "${clip.label}" by ${(drift / fps).toFixed(2)}s.`;
				findings.push(
					makeFinding(
						fps,
						'caption_sync',
						item.from,
						[item.id, clip.id],
						detail,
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
						`Clip "${item.label}" runs to ${maxEndSec.toFixed(2)}s, past the end of "${media.fileName}" (${media.duration.toFixed(2)}s).`,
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
					makeFinding(
						fps,
						'missing_media',
						item.from,
						[item.id],
						`Clip "${item.label}" references missing or offline media.`
					)
				);
			}
		}
	}

	// 13. Very low resolution enlarged above 150 percent
	if (enabledChecks.has('upscaled_media')) {
		for (const item of input.items) {
			if (!isVisibleItem(item) || (item.type !== 'video' && item.type !== 'image')) continue;
			const media = item.mediaId ? input.mediaEntries.get(item.mediaId)?.media : undefined;
			const sourceWidth = item.sourceWidth ?? media?.width;
			const sourceHeight = item.sourceHeight ?? media?.height;
			if (!sourceWidth || !sourceHeight || sourceWidth <= 0 || sourceHeight <= 0) continue;
			const crop = item.crop;
			const effectiveSourceW = sourceWidth * (1 - (crop?.left ?? 0) - (crop?.right ?? 0));
			const effectiveSourceH = sourceHeight * (1 - (crop?.top ?? 0) - (crop?.bottom ?? 0));
			if (effectiveSourceW <= 0 || effectiveSourceH <= 0) continue;

			const renderedW =
				(item.transform?.width ?? sourceWidth) * Math.abs(item.transform?.scaleX ?? 1);
			const renderedH =
				(item.transform?.height ?? sourceHeight) * Math.abs(item.transform?.scaleY ?? 1);
			const scalePercent =
				Math.max(renderedW / effectiveSourceW, renderedH / effectiveSourceH) * 100;
			if (scalePercent > limits.max_scale_percent + 0.5) {
				const locked = isTrackEffectivelyLocked(item.trackId, input.tracks);
				const ratio = limits.max_scale_percent / scalePercent;
				const scaleX = Math.abs(item.transform?.scaleX ?? 1);
				const scaleY = Math.abs(item.transform?.scaleY ?? 1);
				const nextWidth = Math.max(1, Math.round((renderedW * ratio) / scaleX));
				const nextHeight = Math.max(1, Math.round((renderedH * ratio) / scaleY));
				findings.push(
					makeFinding(
						fps,
						'upscaled_media',
						item.from,
						[item.id],
						`Clip "${item.label}" (${sourceWidth}x${sourceHeight}) is enlarged to ${Math.round(scalePercent)}% (limit ${limits.max_scale_percent}%).`,
						locked
							? undefined
							: {
									command: 'item.transform',
									args: {
										itemId: item.id,
										transform: { width: nextWidth, height: nextHeight }
									}
								}
					)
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

			// Start black frames: gap at frame 0, opacity-0/black-only start, or decoded dark frame 0.
			if (firstVisualStart > 0) {
				const canFixStart = Boolean(mainVideoTrack && canClose(mainVideoTrack.id, 0));
				findings.push(
					makeFinding(
						fps,
						'black_frames',
						0,
						[],
						`Video starts with ${firstVisualStart} black frame${firstVisualStart === 1 ? '' : 's'} (${(firstVisualStart / fps).toFixed(2)}s).`,
						canFixStart && mainVideoTrack
							? { command: 'gap.close', args: { frame: 0, trackId: mainVideoTrack.id } }
							: undefined
					)
				);
			} else {
				const atStart = visibleVisuals.filter(
					(item) => item.from <= 0 && item.from + item.durationInFrames > 0
				);
				const hasFadeIn = atStart.some((item) => (item.fadeIn ?? 0) > 0);
				if (atStart.length > 0 && atStart.every(isOpaqueBlackCover)) {
					findings.push(
						makeFinding(
							fps,
							'black_frames',
							0,
							atStart.map((item) => item.id),
							'Video starts on a black frame.'
						)
					);
				} else if (
					!hasFadeIn &&
					input.edgeLuminance?.start !== undefined &&
					input.edgeLuminance.start !== null &&
					input.edgeLuminance.start < 8
				) {
					findings.push(
						makeFinding(
							fps,
							'black_frames',
							0,
							atStart.map((item) => item.id),
							'Video starts on a black frame.'
						)
					);
				}
			}

			// End black frames: audio tail past picture, opacity-0/black-only end, or decoded dark end frame.
			if (lastVisualEnd < totalEnd) {
				const tailFrames = totalEnd - lastVisualEnd;
				const audioTail = findAudioTail(input.items, input.tracks, fps);
				findings.push(
					makeFinding(
						fps,
						'black_frames',
						lastVisualEnd,
						audioTail?.itemIds ?? [],
						`Video ends with ${tailFrames} black frame${tailFrames === 1 ? '' : 's'} (${(tailFrames / fps).toFixed(2)}s) after the picture ends.`,
						audioTail ? { command: 'audio.trimToPicture', args: {} } : undefined
					)
				);
			} else {
				const lastFrame = Math.max(0, lastVisualEnd - 1);
				const atEnd = visibleVisuals.filter(
					(item) => item.from <= lastFrame && item.from + item.durationInFrames > lastFrame
				);
				const hasFadeOut = atEnd.some((item) => (item.fadeOut ?? 0) > 0);
				if (atEnd.length > 0 && atEnd.every(isOpaqueBlackCover)) {
					findings.push(
						makeFinding(
							fps,
							'black_frames',
							lastFrame,
							atEnd.map((item) => item.id),
							'Video ends on a black frame.'
						)
					);
				} else if (
					!hasFadeOut &&
					input.edgeLuminance?.end !== undefined &&
					input.edgeLuminance.end !== null &&
					input.edgeLuminance.end < 8
				) {
					findings.push(
						makeFinding(
							fps,
							'black_frames',
							lastFrame,
							atEnd.map((item) => item.id),
							'Video ends on a black frame.'
						)
					);
				}
			}
		}
	}

	findings.sort((left, right) => left.frame - right.frame || left.check.localeCompare(right.check));
	return {
		checked,
		count: findings.length,
		findings
	};
}
