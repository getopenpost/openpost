/**
 * Rebuild and retime subtitle layers when media clips change speed, speed ramps,
 * direction, or rippled position.
 *
 * Attached transcript captions rebuild cue and word timings from source time
 * (stored media transcripts first, falling back to source times inverted from
 * the previous clip's curve), whether one caption layer covers one clip or
 * spans many clips. Detached and imported captions are scaled when they lie
 * fully inside a changed clip, and otherwise left untouched inside its range.
 */

import type {
	SubtitleCue,
	SubtitleWord,
	TimelineItem,
	TranscriptCaptionSource
} from '../project/types';
import {
	hasVariableSpeed,
	sourceFrameToTimelineOffset,
	timelineOffsetToSourceFrame
} from '../timeline/source-time-map';
import {
	getMediaSourceFps,
	sourceSecondsToTimelinePosition
} from '../timeline/utils/media-item-frames';
import { captionMaxCharsPerLine } from '../typography/caption-style-presets';
import { captionTimelineOffset } from './caption-source-mapping';
import { buildCuesFromWords, type TranscriptWord } from './cues';
import { wordsInSourceWindow } from './source-transcript-model';
import { buildCueText, getCueFormatFlags, parseSubtitleCueText } from './subtitle-cue-format';
import { transcriptionService } from './transcription-service.svelte';

export interface CaptionCueLayout {
	wordsPerLine?: number;
	maxLines?: number;
	maxCharsPerLine?: number;
}

export interface ClipRetimeChange {
	before: TimelineItem;
	after: TimelineItem;
	/** True when playback rate, speed ramp, or direction changed. */
	retimed: boolean;
}

function sourceWindowSeconds(item: TimelineItem, timelineFps: number) {
	const sourceFps = getMediaSourceFps(item, timelineFps);
	const speed = item.speed && item.speed > 0 ? item.speed : 1;
	const sourceStart = item.sourceStart ?? 0;
	const sourceEnd =
		item.sourceEnd ??
		sourceStart + (item.durationInFrames * speed * sourceFps) / Math.max(1, timelineFps);
	const start = Math.max(0, sourceStart / sourceFps);
	const end = Math.max(start, sourceEnd / sourceFps);
	return { start, end };
}

/**
 * Exact continuous inverse of `sourceFrameToTimelineOffset`: maps a clip-local
 * timeline frame offset back to source seconds.
 */
function clipLocalOffsetToSourceSeconds(
	clip: TimelineItem,
	localOffsetFrames: number,
	timelineFps: number
): number {
	const sourceFps = getMediaSourceFps(clip, timelineFps);
	const clamped = Math.max(0, Math.min(clip.durationInFrames, localOffsetFrames));
	if (hasVariableSpeed(clip)) {
		const sourceFrame =
			timelineOffsetToSourceFrame(clip, clamped, timelineFps) + (clip.isReversed ? 1 : 0);
		return Math.max(0, sourceFrame / sourceFps);
	}
	const { start, end } = sourceWindowSeconds(clip, timelineFps);
	const speed = clip.speed && clip.speed > 0 ? clip.speed : 1;
	if (clip.isReversed) {
		return Math.max(start, end - (clamped * speed) / Math.max(1, timelineFps));
	}
	return Math.min(end, start + (clamped * speed) / Math.max(1, timelineFps));
}

/** Map a source-second range [start, end] to clip-local timeline frames [start, end]. */
function sourceRangeToClipLocalFrames(
	clip: TimelineItem,
	startSeconds: number,
	endSeconds: number,
	timelineFps: number
) {
	const first = sourceSecondsToTimelinePosition(clip, startSeconds, timelineFps) - clip.from;
	const second = sourceSecondsToTimelinePosition(clip, endSeconds, timelineFps) - clip.from;
	const low = Math.max(0, Math.min(clip.durationInFrames, Math.min(first, second)));
	const high = Math.max(0, Math.min(clip.durationInFrames, Math.max(first, second)));
	const startFrame = Math.min(clip.durationInFrames - 1, Math.round(low));
	const endFrame = Math.min(clip.durationInFrames, Math.max(startFrame + 1, Math.round(high)));
	return { startFrame, endFrame };
}

/** Rebuilt cues keep the bold, italic, underline and alignment of the cue they overlap most. */
export function carryCueFormatting(
	previous: readonly SubtitleCue[],
	next: SubtitleCue[]
): SubtitleCue[] {
	if (previous.length === 0) return next;
	return next.map((cue) => {
		let best: SubtitleCue | undefined;
		let bestOverlap = 0;
		for (const old of previous) {
			const overlap =
				Math.min(old.endFrame, cue.endFrame) - Math.max(old.startFrame, cue.startFrame);
			if (overlap > bestOverlap) {
				best = old;
				bestOverlap = overlap;
			}
		}
		const source = best ?? previous[0]!;
		return {
			...cue,
			text: buildCueText(
				cue.text,
				getCueFormatFlags(parseSubtitleCueText(source.text)),
				source.text
			)
		};
	});
}

/**
 * Build clip-local subtitle cues from words timed relative to the clip's source
 * window (`0 .. sourceEnd - sourceStart`), honoring constant speed, speed ramps
 * and reverse playback.
 */
export function buildTranscriptCaptionCues(
	source: TimelineItem,
	windowWords: readonly TranscriptWord[],
	timelineFps: number,
	layout: CaptionCueLayout = {}
): SubtitleCue[] {
	const safeFps = Math.max(1, timelineFps);
	const { start: windowStart } = sourceWindowSeconds(source, safeFps);
	const sourceFps = getMediaSourceFps(source, safeFps);
	const mappedWords: TranscriptWord[] = [];
	for (const word of windowWords) {
		const absStart = windowStart + word.startSeconds;
		const absEnd = windowStart + word.endSeconds;
		let firstOffset: number;
		let secondOffset: number;
		if (hasVariableSpeed(source)) {
			firstOffset = sourceFrameToTimelineOffset(source, absStart * sourceFps, safeFps);
			secondOffset = sourceFrameToTimelineOffset(source, absEnd * sourceFps, safeFps);
		} else {
			firstOffset = sourceSecondsToTimelinePosition(source, absStart, safeFps) - source.from;
			secondOffset = sourceSecondsToTimelinePosition(source, absEnd, safeFps) - source.from;
		}
		const startOffset = Math.max(
			0,
			Math.min(source.durationInFrames, Math.min(firstOffset, secondOffset))
		);
		const endOffset = Math.max(
			0,
			Math.min(source.durationInFrames, Math.max(firstOffset, secondOffset))
		);
		if (endOffset <= startOffset) continue;
		mappedWords.push({
			text: word.text,
			startSeconds: startOffset / safeFps,
			endSeconds: endOffset / safeFps
		});
	}
	mappedWords.sort((left, right) => left.startSeconds - right.startSeconds);
	return buildCuesFromWords(mappedWords, {
		fps: safeFps,
		maxWordsPerLine: layout.wordsPerLine,
		maxLines: layout.maxLines,
		maxCharsPerLine: layout.maxCharsPerLine
	});
}

function isAttachedTranscriptCaption(
	item: TimelineItem
): item is TimelineItem & { captionSource: TranscriptCaptionSource } {
	return (
		item.type === 'subtitle' &&
		item.captionSource?.type === 'transcript' &&
		item.captionSource.detached !== true
	);
}

/** Extract source-window-relative words for a clip from stored transcript or caption cues. */
function sourceWordsForSingleClip(
	beforeClip: TimelineItem,
	beforeCaption: TimelineItem,
	timelineFps: number
): TranscriptWord[] | null {
	const { start: winStart, end: winEnd } = sourceWindowSeconds(beforeClip, timelineFps);
	if (beforeClip.mediaId) {
		const stored = transcriptionService.storedTranscript(beforeClip.mediaId);
		if (stored?.words.length) {
			const inWindow = wordsInSourceWindow(stored.words, winStart, winEnd);
			if (inWindow.length > 0) return inWindow;
		}
	}
	const cues = beforeCaption.cues ?? [];
	const words: TranscriptWord[] = [];
	const captionBaseOffset = beforeCaption.from - beforeClip.from;
	for (const cue of cues) {
		if (!cue.words?.length) return null;
		for (const word of cue.words) {
			const first = clipLocalOffsetToSourceSeconds(
				beforeClip,
				captionBaseOffset + word.startFrame,
				timelineFps
			);
			const second = clipLocalOffsetToSourceSeconds(
				beforeClip,
				captionBaseOffset + word.endFrame,
				timelineFps
			);
			const sStart = Math.max(0, Math.min(first, second) - winStart);
			const sEnd = Math.min(winEnd - winStart, Math.max(first, second) - winStart);
			if (sEnd > sStart) words.push({ text: word.text, startSeconds: sStart, endSeconds: sEnd });
		}
	}
	return words.sort((left, right) => left.startSeconds - right.startSeconds);
}

/** Fallback for word-less transcript cues on a single clip: remap cue bounds via source time. */
function remapCueBoundsForClip(
	cues: readonly SubtitleCue[],
	beforeClip: TimelineItem,
	afterClip: TimelineItem,
	beforeCaptionFrom: number,
	timelineFps: number
): SubtitleCue[] {
	const baseOffset = beforeCaptionFrom - beforeClip.from;
	return cues
		.map((cue) => {
			const s1 = clipLocalOffsetToSourceSeconds(
				beforeClip,
				baseOffset + cue.startFrame,
				timelineFps
			);
			const s2 = clipLocalOffsetToSourceSeconds(beforeClip, baseOffset + cue.endFrame, timelineFps);
			const mapped = sourceRangeToClipLocalFrames(
				afterClip,
				Math.min(s1, s2),
				Math.max(s1, s2),
				timelineFps
			);
			return {
				...cue,
				startFrame: mapped.startFrame,
				endFrame: mapped.endFrame
			};
		})
		.sort((left, right) => left.startFrame - right.startFrame);
}

/** Distinct speech/media clips overlapping a timeline range on the owning track (or visual tracks). */
function mediaClipsInRange(
	items: readonly TimelineItem[],
	startFrame: number,
	endFrame: number,
	preferredTrackId?: string
): TimelineItem[] {
	const overlapping = items.filter(
		(item) =>
			(item.type === 'video' || item.type === 'audio') &&
			item.from < endFrame &&
			item.from + item.durationInFrames > startFrame
	);
	const onPreferredTrack = preferredTrackId
		? overlapping.filter((item) => item.trackId === preferredTrackId)
		: [];
	const videoClips = overlapping.filter((item) => item.type === 'video');
	const pool =
		onPreferredTrack.length > 0
			? onPreferredTrack
			: videoClips.length > 0
				? videoClips
				: overlapping;
	// Prefer video over its linked audio companion so each timeline stretch appears once.
	const seenGroups = new Set<string>();
	const sorted = pool.toSorted((left, right) => {
		const byFrom = left.from - right.from;
		if (byFrom !== 0) return byFrom;
		return Number(left.type === 'audio') - Number(right.type === 'audio');
	});
	const result: TimelineItem[] = [];
	for (const clip of sorted) {
		if (clip.linkedGroupId) {
			if (seenGroups.has(clip.linkedGroupId)) continue;
			seenGroups.add(clip.linkedGroupId);
		}
		result.push(clip);
	}
	return result;
}

/**
 * Rebuild a single transcript caption layer that spans multiple clips.
 * Each covered clip contributes words rebuilt from source time onto its new
 * timeline position; cues are re-expressed relative to the caption's new start.
 */
function rebuildSpanningTranscriptCaption(
	beforeCaption: TimelineItem,
	coveredBefore: readonly TimelineItem[],
	afterById: ReadonlyMap<string, TimelineItem>,
	timelineFps: number
): Partial<TimelineItem> | null {
	const pairs = coveredBefore
		.map((before) => ({ before, after: afterById.get(before.id) }))
		.filter(
			(pair): pair is { before: TimelineItem; after: TimelineItem } => pair.after !== undefined
		)
		.sort((left, right) => left.before.from - right.before.from);
	if (pairs.length === 0) return null;

	const safeFps = Math.max(1, timelineFps);
	const beforeCapStart = beforeCaption.from;
	const beforeCapEnd = beforeCaption.from + beforeCaption.durationInFrames;
	const firstPair = pairs[0]!;
	const lastPair = pairs[pairs.length - 1]!;
	const nextFrom = Math.max(
		0,
		firstPair.after.from + Math.max(0, beforeCapStart - firstPair.before.from)
	);
	const nextEnd = Math.max(
		nextFrom + 1,
		lastPair.after.from +
			lastPair.after.durationInFrames -
			Math.max(0, lastPair.before.from + lastPair.before.durationInFrames - beforeCapEnd)
	);
	const nextDuration = Math.max(1, nextEnd - nextFrom);

	// Helper: map any absolute timeline frame from before-space into after-space.
	const mapAbsoluteFrame = (absFrame: number): number => {
		for (const { before, after } of pairs) {
			const bEnd = before.from + before.durationInFrames;
			if (absFrame >= before.from && absFrame <= bEnd) {
				const sourceSec = clipLocalOffsetToSourceSeconds(before, absFrame - before.from, safeFps);
				return sourceSecondsToTimelinePosition(after, sourceSec, safeFps);
			}
		}
		// Gap between clips: shift by the nearest preceding clip's end shift.
		let shift = 0;
		for (const { before, after } of pairs) {
			if (before.from + before.durationInFrames <= absFrame) {
				shift = after.from + after.durationInFrames - (before.from + before.durationInFrames);
			}
		}
		return Math.max(0, absFrame + shift);
	};

	const cues = beforeCaption.cues ?? [];
	const hasAllWords = cues.length > 0 && cues.every((cue) => (cue.words?.length ?? 0) > 0);
	const allStored = pairs.every(
		({ before }) =>
			before.mediaId &&
			(transcriptionService.storedTranscript(before.mediaId)?.words.length ?? 0) > 0
	);

	if (hasAllWords || allStored) {
		const timelineWords: TranscriptWord[] = [];
		const usedClips = new Set<string>();

		// Use stored transcripts where available for each covered clip.
		for (const { before, after } of pairs) {
			if (!before.mediaId) continue;
			const stored = transcriptionService.storedTranscript(before.mediaId);
			if (!stored?.words.length) continue;
			const { start: winStart, end: winEnd } = sourceWindowSeconds(before, safeFps);
			const windowWords = wordsInSourceWindow(stored.words, winStart, winEnd);
			if (windowWords.length === 0) continue;
			usedClips.add(before.id);
			for (const word of windowWords) {
				const absS1 = winStart + word.startSeconds;
				const absS2 = winStart + word.endSeconds;
				const p1 = sourceSecondsToTimelinePosition(after, absS1, safeFps);
				const p2 = sourceSecondsToTimelinePosition(after, absS2, safeFps);
				const startFrame = Math.min(p1, p2);
				const endFrame = Math.max(p1, p2);
				if (endFrame <= startFrame) continue;
				timelineWords.push({
					text: word.text,
					startSeconds: Math.max(0, startFrame - nextFrom) / safeFps,
					endSeconds: Math.max(0, endFrame - nextFrom) / safeFps
				});
			}
		}

		// Fall back to existing caption words for any clip without a stored transcript.
		for (const cue of cues) {
			for (const word of cue.words ?? []) {
				const absStart = beforeCapStart + word.startFrame;
				const absEnd = beforeCapStart + word.endFrame;
				const mid = (absStart + absEnd) / 2;
				const owner = pairs.find(
					({ before }) => mid >= before.from && mid <= before.from + before.durationInFrames
				);
				if (owner && usedClips.has(owner.before.id)) continue;
				const p1 = owner
					? sourceSecondsToTimelinePosition(
							owner.after,
							clipLocalOffsetToSourceSeconds(owner.before, absStart - owner.before.from, safeFps),
							safeFps
						)
					: mapAbsoluteFrame(absStart);
				const p2 = owner
					? sourceSecondsToTimelinePosition(
							owner.after,
							clipLocalOffsetToSourceSeconds(owner.before, absEnd - owner.before.from, safeFps),
							safeFps
						)
					: mapAbsoluteFrame(absEnd);
				const startFrame = Math.min(p1, p2);
				const endFrame = Math.max(p1, p2);
				if (endFrame <= startFrame) continue;
				timelineWords.push({
					text: word.text,
					startSeconds: Math.max(0, startFrame - nextFrom) / safeFps,
					endSeconds: Math.max(0, endFrame - nextFrom) / safeFps
				});
			}
		}

		timelineWords.sort((left, right) => left.startSeconds - right.startSeconds);
		const captionSource =
			beforeCaption.captionSource?.type === 'transcript' ? beforeCaption.captionSource : undefined;
		const rebuilt = buildCuesFromWords(timelineWords, {
			fps: safeFps,
			maxWordsPerLine: captionSource?.wordsPerLine,
			maxLines: captionSource?.maxLines,
			maxCharsPerLine: captionMaxCharsPerLine(beforeCaption)
		});
		const maxCueEnd = rebuilt.reduce((max, cue) => Math.max(max, cue.endFrame), 0);
		return {
			from: nextFrom,
			durationInFrames: Math.max(nextDuration, maxCueEnd),
			cues: carryCueFormatting(cues, rebuilt)
		};
	}

	// Word-less cues fallback
	const remappedCues: SubtitleCue[] = cues
		.map((cue) => {
			const p1 = mapAbsoluteFrame(beforeCapStart + cue.startFrame) - nextFrom;
			const p2 = mapAbsoluteFrame(beforeCapStart + cue.endFrame) - nextFrom;
			const startFrame = Math.max(0, Math.round(Math.min(p1, p2)));
			const endFrame = Math.max(startFrame + 1, Math.round(Math.max(p1, p2)));
			return { ...cue, startFrame, endFrame };
		})
		.sort((left, right) => left.startFrame - right.startFrame);

	return {
		from: nextFrom,
		durationInFrames: nextDuration,
		cues: remappedCues
	};
}

/** Scale cues (and word frames) proportionally when a detached or imported caption scales. */
export function scaleSubtitleCues(
	caption: TimelineItem,
	oldFrom: number,
	oldDuration: number,
	newFrom: number,
	newDuration: number
): SubtitleCue[] | undefined {
	if (!caption.cues) return undefined;
	if (oldDuration <= 0 || newDuration <= 0) return caption.cues;
	const scale = newDuration / oldDuration;
	const isLocal = captionTimelineOffset(caption) === caption.from;

	const mapFrame = (frame: number): number => {
		if (isLocal) {
			return Math.max(0, Math.min(newDuration, Math.round(frame * scale)));
		}
		const rel = frame - oldFrom;
		return Math.max(0, newFrom + Math.round(rel * scale));
	};

	const mapWords = (words: readonly SubtitleWord[] | undefined): SubtitleWord[] | undefined =>
		words?.map((word) => {
			const startFrame = mapFrame(word.startFrame);
			const endFrame = Math.max(startFrame + 1, mapFrame(word.endFrame));
			return { ...word, startFrame, endFrame };
		});

	return caption.cues.map((cue) => {
		const startFrame = mapFrame(cue.startFrame);
		const endFrame = Math.max(startFrame + 1, mapFrame(cue.endFrame));
		return {
			...cue,
			startFrame,
			endFrame,
			...(cue.words && { words: mapWords(cue.words) })
		};
	});
}

/** Shift cues for imported/sequence-timed subtitles when the item moves by `deltaFrames`. */
export function shiftAbsoluteSubtitleCues(
	caption: TimelineItem,
	deltaFrames: number
): SubtitleCue[] | undefined {
	if (!caption.cues || deltaFrames === 0) return caption.cues;
	if (captionTimelineOffset(caption) !== 0) return caption.cues;
	return caption.cues.map((cue) => {
		const startFrame = Math.max(0, cue.startFrame + deltaFrames);
		const endFrame = Math.max(startFrame + 1, cue.endFrame + deltaFrames);
		return {
			...cue,
			startFrame,
			endFrame,
			...(cue.words && {
				words: cue.words.map((word) => {
					const wStart = Math.max(0, word.startFrame + deltaFrames);
					const wEnd = Math.max(wStart + 1, word.endFrame + deltaFrames);
					return { ...word, startFrame: wStart, endFrame: wEnd };
				})
			})
		};
	});
}

/**
 * Compute patches for every subtitle item affected by a speed, speed-ramp,
 * reverse, or rate-stretch edit.
 */
export function buildCaptionPatchesForSpeedChange(params: {
	beforeItems: readonly TimelineItem[];
	afterItems: readonly TimelineItem[];
	changedClips: readonly ClipRetimeChange[];
	lockedTrackIds: ReadonlySet<string>;
	timelineFps: number;
}): Array<{ id: string; patch: Partial<TimelineItem> }> {
	const { beforeItems, afterItems, changedClips, lockedTrackIds, timelineFps } = params;
	if (changedClips.length === 0) return [];

	const beforeById = new Map<string, TimelineItem>();
	for (let i = 0; i < beforeItems.length; i++) {
		const item = beforeItems[i]!;
		beforeById.set(item.id, item);
	}
	const afterById = new Map<string, TimelineItem>();
	for (let i = 0; i < afterItems.length; i++) {
		const item = afterItems[i]!;
		afterById.set(item.id, item);
	}
	const changedById = new Map<string, ClipRetimeChange>();
	for (const change of changedClips) changedById.set(change.before.id, change);

	const patches: Array<{ id: string; patch: Partial<TimelineItem> }> = [];

	for (const beforeItem of beforeItems) {
		if (beforeItem.type !== 'subtitle' || lockedTrackIds.has(beforeItem.trackId)) continue;
		const currentAfter = afterById.get(beforeItem.id);
		if (!currentAfter) continue;

		if (isAttachedTranscriptCaption(beforeItem)) {
			const source = beforeItem.captionSource;
			const capEnd = beforeItem.from + beforeItem.durationInFrames;
			const ownerBefore = beforeById.get(source.clipId);
			const isSingleClip =
				ownerBefore !== undefined &&
				beforeItem.from >= ownerBefore.from - 1 &&
				capEnd <= ownerBefore.from + ownerBefore.durationInFrames + 1;

			if (isSingleClip && ownerBefore) {
				const ownerAfter = afterById.get(ownerBefore.id);
				if (!ownerAfter) continue;
				const change = changedById.get(ownerBefore.id);
				if (change?.retimed) {
					const words = sourceWordsForSingleClip(ownerBefore, beforeItem, timelineFps);
					const { start: sourceStartSeconds, end: sourceEndSeconds } = sourceWindowSeconds(
						ownerAfter,
						timelineFps
					);
					const rebuiltCues =
						words !== null
							? carryCueFormatting(
									beforeItem.cues ?? [],
									buildTranscriptCaptionCues(ownerAfter, words, timelineFps, {
										wordsPerLine: source.wordsPerLine,
										maxLines: source.maxLines,
										maxCharsPerLine: captionMaxCharsPerLine(beforeItem)
									})
								)
							: remapCueBoundsForClip(
									beforeItem.cues ?? [],
									ownerBefore,
									ownerAfter,
									beforeItem.from,
									timelineFps
								);
					patches.push({
						id: beforeItem.id,
						patch: {
							from: ownerAfter.from,
							durationInFrames: ownerAfter.durationInFrames,
							captionSource: {
								...source,
								sourceStartSeconds,
								sourceEndSeconds,
								playbackSpeed: ownerAfter.speed ?? 1,
								isReversed: ownerAfter.isReversed === true
							},
							cues: rebuiltCues
						}
					});
				} else if (ownerAfter.from !== ownerBefore.from) {
					const deltaFrom = ownerAfter.from - ownerBefore.from;
					patches.push({
						id: beforeItem.id,
						patch: { from: Math.max(0, beforeItem.from + deltaFrom) }
					});
				}
				continue;
			}

			// Multi-clip spanning transcript caption layer
			const covered = mediaClipsInRange(beforeItems, beforeItem.from, capEnd, ownerBefore?.trackId);
			const anyAffected = covered.some((clip) => {
				const after = afterById.get(clip.id);
				return (
					changedById.has(clip.id) ||
					(after !== undefined &&
						(after.from !== clip.from || after.durationInFrames !== clip.durationInFrames))
				);
			});
			if (anyAffected && covered.length > 0) {
				const patch = rebuildSpanningTranscriptCaption(beforeItem, covered, afterById, timelineFps);
				if (patch) patches.push({ id: beforeItem.id, patch });
			}
			continue;
		}

		// Detached transcript captions or imported/embedded subtitles
		const capEnd = beforeItem.from + beforeItem.durationInFrames;
		const containingChange = changedClips.find(
			(change) =>
				beforeItem.from >= change.before.from &&
				capEnd <= change.before.from + change.before.durationInFrames
		);
		if (containingChange) {
			const oldClipDur = containingChange.before.durationInFrames;
			const newClipDur = containingChange.after.durationInFrames;
			if (
				oldClipDur > 0 &&
				(newClipDur !== oldClipDur || containingChange.after.from !== containingChange.before.from)
			) {
				const relStart = beforeItem.from - containingChange.before.from;
				const relEnd = capEnd - containingChange.before.from;
				const scale = newClipDur / oldClipDur;
				const nextFrom = containingChange.after.from + Math.round(relStart * scale);
				const nextEnd = Math.min(
					containingChange.after.from + newClipDur,
					containingChange.after.from + Math.round(relEnd * scale)
				);
				const nextDuration = Math.max(1, nextEnd - nextFrom);
				const nextCues = scaleSubtitleCues(
					beforeItem,
					beforeItem.from,
					beforeItem.durationInFrames,
					nextFrom,
					nextDuration
				);
				patches.push({
					id: beforeItem.id,
					patch: {
						from: nextFrom,
						durationInFrames: nextDuration,
						...(nextCues && { cues: nextCues })
					}
				});
			}
			continue;
		}

		// Imported subtitle shifted downstream by ripple: keep absolute cues aligned with item.from.
		if (captionTimelineOffset(beforeItem) === 0 && currentAfter.from !== beforeItem.from) {
			const delta = currentAfter.from - beforeItem.from;
			const shiftedCues = shiftAbsoluteSubtitleCues(beforeItem, delta);
			if (shiftedCues) {
				patches.push({ id: beforeItem.id, patch: { cues: shiftedCues } });
			}
		}
	}

	return patches;
}
