/*
 * Listen again to the recording as it is cut now and compare that with the words that should be
 * there. A cut a few hundredths of a second off takes the start of a word or leaves a piece of
 * one behind, and the transcript, which was made before the cut, cannot show it.
 *
 * Only the recording plays: no music, voice effects or levels, which cost far more time than
 * they change about the words. Reads the timeline and changes nothing.
 */
import { MIX_SAMPLE_RATE, mixAudioWindows } from '../audio/bounded-audio-mixer';
import { activeExportableSequence } from '../export/active-sequence.svelte';
import { mediaPool } from '../media/pool.svelte';
import { planNestedMixdown, sliceMixEntries, type MixEntry } from '../media/render-plan';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { getItemSourceSpanSeconds } from '../timeline/utils/media-item-frames';
import type { PCMChunk } from '@openpost/editor-shared/transcript';
import {
	cutDifferences,
	cutPlaces,
	type CutClip,
	type CutDifference,
	type SpokenWord
} from './cut-differences';
import { CUT_SPEECH_SAMPLE_RATE, planCutWindowExtraction } from './engine/lib/cut-audio-mix';
import {
	buildCutCacheKey,
	CutCheckWordCache,
	mergeHeardWords,
	planCheckAudioWindows,
	wordsAroundCut,
	type MediaFingerprint,
	type TimelineAudioWindow
} from './engine/lib/cut-check-planner';
import { transcribeCutWindows, transcribePcmChunks } from './engine/transcriber';
import { speechScopeClipIds } from './speech-workflow.svelte';
import { loadTimelineTranscripts, timelineTranscript } from './timeline-transcript.svelte';
import {
	defaultTranscriptionSelection,
	transcriptionService
} from './transcription-service.svelte';

const SAMPLES_PER_OUTPUT = MIX_SAMPLE_RATE / CUT_SPEECH_SAMPLE_RATE;
const FALLBACK_CHUNK_SAMPLES = CUT_SPEECH_SAMPLE_RATE * 32;
const FALLBACK_OVERLAP_SAMPLES = Math.round(CUT_SPEECH_SAMPLE_RATE * 2.5);
const FALLBACK_ADVANCE_SAMPLES = FALLBACK_CHUNK_SAMPLES - FALLBACK_OVERLAP_SAMPLES;

/** What reads the recordings and hears their words. */
interface CutSpeech {
	readMedia: typeof resolveMediaBlob;
	hearWindows: typeof transcribeCutWindows;
	hearChunks: typeof transcribePcmChunks;
}

export type CheckCutsResult =
	| { ok: true; cuts: number; words: number; differences: CutDifference[] }
	| { ok: false; code: 'no-transcript' };

/** Mix fallback windows (reversed, sped-up, pitched, ducked, tone) straight into 16 kHz PCM chunks. */
async function mixFallbackWindowChunks(
	entries: MixEntry[],
	windows: readonly TimelineAudioWindow[],
	totalDuration: number,
	signal?: AbortSignal
): Promise<PCMChunk[]> {
	const chunks: PCMChunk[] = [];
	for (let w = 0; w < windows.length; w += 1) {
		const win = windows[w]!;
		const isLastWindow = w === windows.length - 1;
		const spanSeconds = win.end - win.start;
		if (!(spanSeconds > 0)) continue;
		const parts: Float32Array[] = [];
		let total16k = 0;
		for await (const { samples } of mixAudioWindows(
			sliceMixEntries(entries, win.start, win.end),
			spanSeconds,
			signal
		)) {
			// The mixer always answers in stereo.
			const left = samples[0]!;
			const right = samples[1]!;
			const len = Math.floor(left.length / SAMPLES_PER_OUTPUT);
			const part = new Float32Array(len);
			const inv = 1 / (2 * SAMPLES_PER_OUTPUT);
			for (let i = 0; i < len; i += 1) {
				let sum = 0;
				const from = i * SAMPLES_PER_OUTPUT;
				for (let s = from; s < from + SAMPLES_PER_OUTPUT; s += 1) {
					sum += left[s]! + right[s]!;
				}
				part[i] = Math.max(-1, Math.min(1, sum * inv));
			}
			parts.push(part);
			total16k += len;
		}
		const mono = new Float32Array(total16k);
		let pos = 0;
		for (const part of parts) {
			mono.set(part, pos);
			pos += part.length;
		}
		let offset = 0;
		while (offset < mono.length) {
			const endOffset = Math.min(mono.length, offset + FALLBACK_CHUNK_SAMPLES);
			const isLastChunk = endOffset >= mono.length;
			chunks.push({
				samples: offset === 0 && isLastChunk ? mono : mono.slice(offset, endOffset),
				timestamp: win.start + offset / CUT_SPEECH_SAMPLE_RATE,
				final: isLastWindow && isLastChunk,
				totalDuration
			});
			if (isLastChunk) break;
			offset += FALLBACK_ADVANCE_SAMPLES;
		}
	}
	if (chunks.length > 0 && !chunks.at(-1)!.final) {
		chunks.push({
			samples: new Float32Array(0),
			timestamp: totalDuration,
			final: true,
			totalDuration
		});
	}
	return chunks;
}

export class CutChecker {
	/** Per-cut heard-word cache keyed relative to each cut's start, surviving timeline ripples. */
	private readonly heardCache = new CutCheckWordCache();

	constructor(
		private readonly speech: CutSpeech = {
			readMedia: resolveMediaBlob,
			hearWindows: transcribeCutWindows,
			hearChunks: transcribePcmChunks
		}
	) {}

	async check(
		range: { startSeconds?: number; endSeconds?: number } = {},
		signal?: AbortSignal
	): Promise<CheckCutsResult> {
		await loadTimelineTranscripts();
		const { items, fps } = timelineStore;
		const heardIds = new Set(speechScopeClipIds('timeline'));
		const transcript = timelineTranscript([...heardIds]);
		const recordings = new Set(transcript.map((word) => word.mediaId));
		const clips = items.flatMap((item): (CutClip & { id: string })[] => {
			const span = getItemSourceSpanSeconds(item, fps);
			if (!span || !heardIds.has(item.id) || !recordings.has(item.mediaId!)) return [];
			return [
				{
					id: item.id,
					mediaId: item.mediaId!,
					start: item.from / fps,
					end: (item.from + item.durationInFrames) / fps,
					sourceStart: item.isReversed ? span.end : span.start,
					sourceEnd: item.isReversed ? span.start : span.end
				}
			];
		});
		const timeline = activeExportableSequence()?.project.timeline;
		const end = Math.min(
			range.endSeconds ?? Infinity,
			Math.max(0, ...clips.map((clip) => clip.end))
		);
		const start = Math.min(range.startSeconds ?? 0, end);
		const inRange = (at: number) => at >= start && at <= end;
		const expected = transcript
			.map((word) => ({
				text: word.text,
				start: word.timelineStartFrame / fps,
				end: word.timelineEndFrame / fps
			}))
			.filter((word) => inRange(word.start) && inRange(word.end));
		if (!timeline || expected.length === 0) return { ok: false, code: 'no-transcript' };

		const cuts = cutPlaces(clips, expected).filter((cut) => cut.end >= start && cut.start <= end);
		if (cuts.length === 0) {
			return { ok: true, cuts: 0, words: expected.length, differences: [] };
		}

		const ids = new Set(clips.map((clip) => clip.id));
		const entries = planNestedMixdown(
			timeline.items ?? [],
			timeline.tracks ?? [],
			fps,
			timeline.transitions ?? [],
			timeline.compositions ?? []
		)
			.filter((entry) => ids.has(entry.itemId))
			.map((entry) => ({
				...entry,
				audioEqStages: [],
				audioEffects: [],
				noiseReduction: undefined,
				loudness: undefined
			}));

		const main = transcriptionService.storedTranscript(transcript[0]!.mediaId);
		const selection = main
			? { model: main.resolvedModel, language: main.language, quantization: main.quantization }
			: defaultTranscriptionSelection();

		const mediaById = new Map<string, MediaFingerprint>();
		for (const entry of entries) {
			if (mediaById.has(entry.mediaId)) continue;
			const media = mediaPool.get(entry.mediaId);
			if (media) {
				mediaById.set(entry.mediaId, {
					mediaId: media.id,
					fileSize: media.fileSize,
					fileLastModified: media.fileLastModified,
					contentHash: media.contentHash
				});
			}
		}

		const cutKeys: string[] = [];
		const wordGroups: (readonly SpokenWord[])[] = [];
		const uncachedIndices: number[] = [];

		for (let i = 0; i < cuts.length; i += 1) {
			const cut = cuts[i]!;
			const key = buildCutCacheKey({
				cut,
				entries,
				selection,
				mediaById,
				rangeStart: start,
				rangeEnd: end
			});
			cutKeys.push(key);
			const cached = this.heardCache.get(key, cut.start);
			if (cached) wordGroups.push(cached);
			else uncachedIndices.push(i);
		}

		if (uncachedIndices.length > 0) {
			const windows = planCheckAudioWindows(cuts, uncachedIndices, start, end);
			const { fast, fallback } = planCutWindowExtraction(windows, entries);
			const freshWords: SpokenWord[] = [];
			const totalDuration = Math.max(0.01, end);

			if (fast.length > 0) {
				const neededMediaIds = new Set<string>();
				for (const plan of fast) {
					for (const slice of plan.slices) neededMediaIds.add(slice.mediaId);
				}
				const files: Record<string, File> = {};
				await Promise.all(
					[...neededMediaIds].map(async (mediaId) => {
						const media = mediaPool.get(mediaId);
						if (!media) throw new Error("A timeline clip's media is unavailable.");
						const blob = await this.speech.readMedia(media);
						files[mediaId] =
							blob instanceof File
								? blob
								: new File([blob], media.fileName, { type: blob.type || media.mimeType });
					})
				);
				const heardFast = await this.speech.hearWindows(files, fast, totalDuration, {
					...selection,
					signal
				});
				for (const word of heardFast) {
					freshWords.push({ text: word.text, start: word.start, end: word.end });
				}
			}

			if (fallback.length > 0) {
				const fallbackChunks = await mixFallbackWindowChunks(
					entries,
					fallback,
					totalDuration,
					signal
				);
				if (fallbackChunks.length > 0) {
					const heardFallback = await this.speech.hearChunks(fallbackChunks, {
						...selection,
						signal
					});
					for (const word of heardFallback) {
						freshWords.push({ text: word.text, start: word.start, end: word.end });
					}
				}
			}

			freshWords.sort((a, b) => a.start - b.start || a.end - b.end);
			for (const idx of uncachedIndices) {
				const cut = cuts[idx]!;
				this.heardCache.set(cutKeys[idx]!, cut.start, wordsAroundCut(freshWords, cut));
			}
			wordGroups.push(freshWords);
		}

		const heard = mergeHeardWords(wordGroups);
		const differences = cutDifferences({ expected, heard, cuts });

		return {
			ok: true,
			cuts: cuts.length,
			words: expected.length,
			differences
		};
	}
}

export const cutChecker = new CutChecker();
