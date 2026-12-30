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
import { planNestedMixdown, sliceMixEntries, type MixEntry } from '../media/render-plan';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { getItemSourceSpanSeconds } from '../timeline/utils/media-item-frames';
import { cutDifferences, cutPlaces, type CutClip, type CutDifference } from './cut-differences';
import { speechScopeClipIds } from './speech-workflow.svelte';
import { loadTimelineTranscripts, timelineTranscript } from './timeline-transcript.svelte';
import { transcribeSource } from './transcribe-action';
import {
	defaultTranscriptionSelection,
	transcriptionService
} from './transcription-service.svelte';

const SPEECH_SAMPLE_RATE = 16_000;
const SAMPLES_PER_OUTPUT = MIX_SAMPLE_RATE / SPEECH_SAMPLE_RATE;

export type CheckCutsResult =
	| { ok: true; cuts: number; words: number; differences: CutDifference[] }
	| { ok: false; code: 'no-transcript' };

/** The mix as a mono recording for the transcriber. Blob parts keep hours of sound off the heap. */
async function speechFile(entries: MixEntry[], seconds: number, signal?: AbortSignal) {
	const parts: Int16Array<ArrayBuffer>[] = [];
	let bytes = 0;
	for await (const { samples } of mixAudioWindows(entries, seconds, signal)) {
		const [left, right] = samples as [Float32Array, Float32Array];
		const part = new Int16Array(Math.floor(left.length / SAMPLES_PER_OUTPUT));
		for (let index = 0; index < part.length; index += 1) {
			let sum = 0;
			const from = index * SAMPLES_PER_OUTPUT;
			for (let sample = from; sample < from + SAMPLES_PER_OUTPUT; sample += 1)
				sum += left[sample]! + right[sample]!;
			part[index] = Math.max(-1, Math.min(1, sum / (2 * SAMPLES_PER_OUTPUT))) * 0x7fff;
		}
		parts.push(part);
		bytes += part.byteLength;
	}
	const header = new DataView(new ArrayBuffer(44));
	const text = (at: number, value: string) =>
		[...value].forEach((letter, index) => header.setUint8(at + index, letter.charCodeAt(0)));
	text(0, 'RIFF');
	header.setUint32(4, 36 + bytes, true);
	text(8, 'WAVEfmt ');
	header.setUint32(16, 16, true);
	header.setUint16(20, 1, true);
	header.setUint16(22, 1, true);
	header.setUint32(24, SPEECH_SAMPLE_RATE, true);
	header.setUint32(28, SPEECH_SAMPLE_RATE * 2, true);
	header.setUint16(32, 2, true);
	header.setUint16(34, 16, true);
	text(36, 'data');
	header.setUint32(40, bytes, true);
	return new File([header, ...parts], 'cut.wav', { type: 'audio/wav' });
}

export async function checkCuts(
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
	const end = Math.min(range.endSeconds ?? Infinity, Math.max(0, ...clips.map((clip) => clip.end)));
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
	const file = await speechFile(sliceMixEntries(entries, start, end), end - start, signal);
	const main = transcriptionService.storedTranscript(transcript[0]!.mediaId);
	const heard = await transcribeSource(file, {
		...(main
			? { model: main.resolvedModel, language: main.language, quantization: main.quantization }
			: defaultTranscriptionSelection()),
		signal
	});
	const cuts = cutPlaces(clips, expected).filter((cut) => cut.end >= start && cut.start <= end);
	return {
		ok: true,
		cuts: cuts.length,
		words: expected.length,
		differences: cutDifferences({
			expected,
			heard: heard.map((word) => ({
				text: word.text,
				start: word.startSeconds + start,
				end: word.endSeconds + start
			})),
			cuts
		})
	};
}
