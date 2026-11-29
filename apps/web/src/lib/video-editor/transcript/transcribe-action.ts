/**
 * End-to-end transcription action: stream a clip through the selected local
 * speech engine and convert word timings into cues on a subtitle
 * item as one undoable step.
 *
 * Ported from FreeCut (MIT) transcription flow, retargeted to OpenPost's
 * timeline store and cue model.
 */

import { UserFacingError } from '$lib/errors';
import type { SubtitleCue, TimelineItem } from '../project/types';
import { m } from '$lib/paraglide/messages';
import { execute } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { editorSettings } from '../settings/editor-settings.svelte';
import {
	captionStylePresetById,
	captionMaxCharsPerLine,
	defaultCaptionCueLayout,
	defaultCaptionStylePresetFor,
	resolveCaptionStylePatch
} from '../typography/caption-style-presets';
import { buildCuesFromWords, type TranscriptWord } from './cues';
import { wordsInSourceWindow } from './source-transcript-model';
import { buildCueText, getCueFormatFlags, parseSubtitleCueText } from './subtitle-cue-format';
import { BrowserTranscriber } from './engine/transcriber';
import type { TranscribeOptions } from '@openpost/editor-shared/transcript';
import { isTrackEffectivelyLocked } from '../timeline/utils/track-groups';
import { ensureOpenTrackForRange } from '../timeline/actions/track-placement';

export interface TranscriptionSourceWindow {
	sourceStartSeconds: number;
	sourceEndSeconds: number;
}

export interface TranscriptionSourceSnapshot extends TranscriptionSourceWindow {
	itemId: string;
	mediaId: string;
	from: number;
	durationInFrames: number;
	sourceStart?: number;
	sourceEnd?: number;
	sourceFps: number;
	speed: number;
	isReversed: boolean;
}

export function transcriptionSourceWindow(
	item: TimelineItem,
	timelineFps = timelineStore.fps
): TranscriptionSourceWindow {
	const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : 30;
	const speed = item.speed && item.speed > 0 ? item.speed : 1;
	const sourceStartSeconds = Math.max(0, (item.sourceStart ?? 0) / sourceFps);
	const derivedSourceEnd =
		(item.sourceStart ?? 0) +
		(item.durationInFrames * speed * sourceFps) / Math.max(1, timelineFps);
	const sourceEndSeconds = Math.max(
		sourceStartSeconds,
		(item.sourceEnd ?? derivedSourceEnd) / sourceFps
	);
	return { sourceStartSeconds, sourceEndSeconds };
}

export function captureTranscriptionSource(item: TimelineItem): TranscriptionSourceSnapshot {
	const sourceFps = item.sourceFps && item.sourceFps > 0 ? item.sourceFps : 30;
	const speed = item.speed && item.speed > 0 ? item.speed : 1;
	return {
		itemId: item.id,
		mediaId: item.mediaId ?? '',
		from: item.from,
		durationInFrames: item.durationInFrames,
		sourceStart: item.sourceStart,
		sourceEnd: item.sourceEnd,
		sourceFps,
		speed,
		isReversed: item.isReversed === true,
		...transcriptionSourceWindow(item)
	};
}

function sourceStillMatches(
	item: TimelineItem,
	expected: TranscriptionSourceWindow | TranscriptionSourceSnapshot
): boolean {
	const currentWindow = transcriptionSourceWindow(item);
	if (
		currentWindow.sourceStartSeconds !== expected.sourceStartSeconds ||
		currentWindow.sourceEndSeconds !== expected.sourceEndSeconds
	) {
		return false;
	}
	if (!('itemId' in expected)) return true;
	const current = captureTranscriptionSource(item);
	return (
		current.itemId === expected.itemId &&
		current.mediaId === expected.mediaId &&
		current.from === expected.from &&
		current.durationInFrames === expected.durationInFrames &&
		current.sourceStart === expected.sourceStart &&
		current.sourceEnd === expected.sourceEnd &&
		current.sourceFps === expected.sourceFps &&
		current.speed === expected.speed &&
		current.isReversed === expected.isReversed
	);
}

/** Transcribe an explicit source window without requiring a timeline item. */
export async function transcribeSource(
	file: File,
	options: TranscribeOptions = {}
): Promise<TranscriptWord[]> {
	const transcriber = new BrowserTranscriber();
	const segments = await transcriber.transcribe(file, options).collect();
	return segments.flatMap((segment) =>
		(segment.words ?? []).map((word) => ({
			text: word.text,
			startSeconds: word.start,
			endSeconds: word.end
		}))
	);
}

/** How many words a caption line and cue hold; unset values use the cue builder defaults. */
export interface CaptionCueLayout {
	wordsPerLine?: number;
	maxLines?: number;
	/** From the caption box and font size; see `captionMaxCharsPerLine`. */
	maxCharsPerLine?: number;
}

/**
 * Caption cues for a clip from words timed relative to its transcription window. Cue frames
 * are clip-local and follow the clip's speed and direction.
 */
export function transcriptCaptionCues(
	source: TimelineItem,
	words: readonly TranscriptWord[],
	timelineFps = timelineStore.fps,
	layout: CaptionCueLayout = {}
): SubtitleCue[] {
	const speed = source.speed && source.speed > 0 ? source.speed : 1;
	const { sourceStartSeconds, sourceEndSeconds } = transcriptionSourceWindow(source, timelineFps);
	const cueWords = source.isReversed
		? words
				.map((word) => ({
					...word,
					startSeconds: Math.max(0, sourceEndSeconds - sourceStartSeconds - word.endSeconds),
					endSeconds: Math.max(0, sourceEndSeconds - sourceStartSeconds - word.startSeconds)
				}))
				.toSorted((left, right) => left.startSeconds - right.startSeconds)
		: [...words];
	return buildCuesFromWords(cueWords, {
		fps: timelineFps / speed,
		maxWordsPerLine: layout.wordsPerLine,
		maxLines: layout.maxLines,
		maxCharsPerLine: layout.maxCharsPerLine
	});
}

/** Rebuilt cues keep the bold, italic, underline and alignment of the cue they overlap most. */
function carryCueFormatting(previous: readonly SubtitleCue[], next: SubtitleCue[]): SubtitleCue[] {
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
 * Captions derive from the transcript: after the words of a media file change, rebuild the cue
 * text of every caption layer generated from it, keeping each layer's style and placement.
 * Layers whose text the user edited directly are detached and keep their cues.
 */
export function resyncTranscriptCaptions(
	mediaId: string,
	mediaWords: readonly TranscriptWord[]
): number {
	const targets = timelineStore.items.filter(
		(item) =>
			item.type === 'subtitle' &&
			item.captionSource?.type === 'transcript' &&
			item.captionSource.mediaId === mediaId &&
			item.captionSource.detached !== true &&
			!isTrackEffectivelyLocked(item.trackId, timelineStore.tracks)
	);
	const updates = targets.flatMap((caption) => {
		const captionSource = caption.captionSource;
		if (captionSource?.type !== 'transcript') return [];
		const source = timelineStore.itemById.get(captionSource.clipId);
		if (!source) return [];
		const { sourceStartSeconds, sourceEndSeconds } = transcriptionSourceWindow(source);
		const words = wordsInSourceWindow(mediaWords, sourceStartSeconds, sourceEndSeconds);
		return [
			{
				id: caption.id,
				patch: {
					cues: carryCueFormatting(
						caption.cues ?? [],
						transcriptCaptionCues(source, words, timelineStore.fps, {
							...captionSource,
							maxCharsPerLine: captionMaxCharsPerLine(caption)
						})
					)
				}
			}
		];
	});
	if (updates.length === 0) return 0;
	execute('SYNC_TRANSCRIPT_CAPTIONS', () => timelineStore._updateItems(updates));
	return updates.length;
}

/** Create or replace the generated subtitle item for one exact clip source window. */
export interface GeneratedCaptionCanvas {
	width: number;
	height: number;
}

export function addGeneratedSubtitleItem(
	sourceItemId: string,
	words: TranscriptWord[],
	expectedSource?: TranscriptionSourceWindow | TranscriptionSourceSnapshot,
	canvas: GeneratedCaptionCanvas = { width: 1920, height: 1080 }
): string {
	// SAFETY: execute returns the action's own string id unchanged.
	return execute('ADD_GENERATED_SUBTITLES', () => {
		const source = timelineStore.itemById.get(sourceItemId);
		if (!source) throw new Error('Source clip is gone');
		if (expectedSource && !sourceStillMatches(source, expectedSource)) {
			throw new UserFacingError(m.video_editor_transcribe_source_changed());
		}
		const speed = source.speed && source.speed > 0 ? source.speed : 1;
		const { sourceStartSeconds, sourceEndSeconds } = transcriptionSourceWindow(source);
		const matches = timelineStore.items.filter(
			(item) => item.captionSource?.type === 'transcript' && item.captionSource.clipId === source.id
		);
		const resolvedCanvas =
			canvas.width > 0 && canvas.height > 0 ? canvas : { width: 1920, height: 1080 };
		const previousSource = matches[0]?.captionSource;
		const layout: CaptionCueLayout =
			previousSource?.type === 'transcript'
				? { wordsPerLine: previousSource.wordsPerLine, maxLines: previousSource.maxLines }
				: defaultCaptionCueLayout(resolvedCanvas.width, resolvedCanvas.height);
		if (matches.some((item) => isTrackEffectivelyLocked(item.trackId, timelineStore.tracks))) {
			throw new UserFacingError(m.video_editor_transcribe_unlock_existing());
		}
		const existing = matches[0];
		if (
			!existing &&
			!timelineStore.tracks.some(
				(track) =>
					track.kind === 'video' && !isTrackEffectivelyLocked(track.id, timelineStore.tracks)
			)
		) {
			throw new UserFacingError(m.video_editor_transcribe_unlock_track());
		}
		const id = existing?.id ?? crypto.randomUUID();
		const label = m.video_editor_speech_captions();
		const targetTrack = ensureOpenTrackForRange({
			kind: 'video',
			itemType: 'subtitle',
			from: source.from,
			durationInFrames: source.durationInFrames,
			preferredTrackId: existing?.trackId,
			ignoredItemIds: new Set(matches.map((item) => item.id))
		});
		const style = existing
			? {}
			: resolveCaptionStylePatch(
					captionStylePresetById(
						defaultCaptionStylePresetFor(
							resolvedCanvas.width,
							resolvedCanvas.height,
							editorSettings.defaultCaptionStylePresetId
						)
					),
					resolvedCanvas.width,
					resolvedCanvas.height
				);
		const cues = transcriptCaptionCues(source, words, timelineStore.fps, {
			...layout,
			maxCharsPerLine: captionMaxCharsPerLine({ ...existing, ...style })
		});
		if (cues.length === 0) throw new Error('Transcription produced no words');
		const nextItem = {
			...(existing ?? {}),
			...style,
			id,
			trackId: targetTrack.id,
			from: source.from,
			durationInFrames: source.durationInFrames,
			label,
			type: 'subtitle',
			captionSource: {
				type: 'transcript',
				clipId: source.id,
				mediaId: source.mediaId ?? '',
				sourceStartSeconds,
				sourceEndSeconds,
				playbackSpeed: speed,
				isReversed: source.isReversed === true,
				...(layout.wordsPerLine !== undefined && { wordsPerLine: layout.wordsPerLine }),
				...(layout.maxLines !== undefined && { maxLines: layout.maxLines })
			},
			cues
		} satisfies TimelineItem;
		const duplicateIds = new Set(matches.slice(1).map((item) => item.id));
		const nextItems = timelineStore.items
			.filter((item) => !duplicateIds.has(item.id))
			.map((item) => (item.id === id ? nextItem : item));
		if (!existing) nextItems.push(nextItem);
		timelineStore._setItems(nextItems);
		return id;
	}) as string;
}
