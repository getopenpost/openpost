/**
 * A clip's enhanced voice for preview: the same stage export runs, over the part of the recording
 * the clip plays. Only that part is decoded, so a cut hour-long recording previews like a short one.
 */
import { downmixToOutputChannels } from './sample-rate-converter';
import type { MixEntry } from '../media/mix-types';
import type { MixSources } from './mix-sources';
import { joinVoiceCuts } from './voice-cuts';
import { voiceProfileOf } from './voice-profile';
import { VOICE_LOOKAHEAD_SECONDS, VoiceStage, voiceStageStart } from './voice-stage';

/** Clips prepare this much around their ends, so small trims need no new pass. */
const RANGE_STEP_SECONDS = 4;
const READ_SECONDS = 5;
const KEEP_OPEN_MS = 60_000;

let shared: {
	/** Decoding is heavy code that opening the editor should not wait for. */
	sources: Promise<MixSources>;
	users: number;
	timer?: ReturnType<typeof setTimeout>;
} | null = null;

/** Clips mount one after another and usually play the same file, which stays open meanwhile. */
async function withSources<T>(use: (sources: MixSources) => Promise<T>): Promise<T> {
	const open = (shared ??= {
		sources: import('./mix-sources').then(({ MixSources }) => new MixSources()),
		users: 0
	});
	clearTimeout(open.timer);
	open.users++;
	try {
		return await use(await open.sources);
	} finally {
		if (--open.users === 0)
			open.timer = setTimeout(() => {
				if (shared === open) shared = null;
				void open.sources.then((sources) => sources.dispose());
			}, KEEP_OPEN_MS);
	}
}

export interface VoicePreviewRange {
	mediaId: string;
	audioStreamIndex?: number;
	strength: number;
	/** Source seconds. */
	start: number;
	end: number;
}

/** The range to prepare for a clip that plays these source seconds. */
export function voicePreviewRange(
	startSeconds: number,
	endSeconds: number
): Pick<VoicePreviewRange, 'start' | 'end'> {
	return {
		start: Math.max(0, Math.floor(startSeconds / RANGE_STEP_SECONDS) * RANGE_STEP_SECONDS),
		end: Math.ceil(endSeconds / RANGE_STEP_SECONDS) * RANGE_STEP_SECONDS
	};
}

export function renderVoiceRange(
	range: VoicePreviewRange,
	signal?: AbortSignal
): Promise<{ channels: Float32Array[]; sampleRate: number } | null> {
	return withSources(async (sources) => {
		const open = () => sources.open(range.mediaId, range.audioStreamIndex, signal);
		const profile = await voiceProfileOf(range.mediaId, range.audioStreamIndex, open);
		signal?.throwIfAborted();
		const reader = await open();
		try {
			const { sampleRate } = reader;
			const outputStart = Math.round(range.start * sampleRate);
			const outputEnd = Math.round(Math.min(range.end, await reader.duration()) * sampleRate);
			if (outputEnd <= outputStart) return null;
			const inputStart = voiceStageStart(outputStart, sampleRate);
			const readEnd = outputEnd / sampleRate + VOICE_LOOKAHEAD_SECONDS;
			const output = [0, 1].map(() => new Float32Array(outputEnd - outputStart));
			const stage =
				profile &&
				new VoiceStage(2, sampleRate, profile, range.strength, {
					inputStart,
					outputStart,
					outputEnd
				});
			let written = 0;
			for (let at = profile ? inputStart / sampleRate : range.start; at < readEnd;) {
				const next = Math.min(readEnd, at + READ_SECONDS);
				const decoded = await reader.read(at, next, readEnd);
				at = next;
				const heard = decoded.channels.length
					? downmixToOutputChannels(decoded.channels, 2)
					: [new Float32Array(0), new Float32Array(0)];
				const ready = stage ? stage.process(heard, at >= readEnd) : heard;
				for (const [channel, samples] of ready.entries())
					output[channel]!.set(samples.subarray(0, output[channel]!.length - written), written);
				written = Math.min(output[0]!.length, written + ready[0]!.length);
				// Let a newer edit or a seek stop this one.
				await new Promise<void>((resolve) => setTimeout(resolve, 0));
				signal?.throwIfAborted();
			}
			return { channels: output, sampleRate };
		} finally {
			await reader.close();
		}
	});
}

/** The entries export adds where an enhanced voice has a gap. */
export function voiceRoomEntries(entries: MixEntry[], signal: AbortSignal): Promise<MixEntry[]> {
	return withSources(async (sources) => {
		const planned = new Set(entries.map((entry) => entry.itemId));
		const joined = await joinVoiceCuts(entries, (entry) =>
			voiceProfileOf(entry.mediaId, entry.audioStreamIndex, () =>
				sources.open(entry.mediaId, entry.audioStreamIndex, signal)
			)
		);
		return joined.filter((entry) => !planned.has(entry.itemId));
	});
}

/** What a preview clip plays: its samples and the source second they start at. */
export async function voicePreviewAudio(
	range: VoicePreviewRange,
	signal: AbortSignal
): Promise<{ buffer: AudioBuffer; startSeconds: number }> {
	const rendered = await renderVoiceRange(range, signal);
	if (!rendered) throw new Error('This part of the recording has no sound.');
	const buffer = new AudioBuffer({
		length: rendered.channels[0]!.length,
		numberOfChannels: 2,
		sampleRate: rendered.sampleRate
	});
	rendered.channels.forEach((samples, channel) =>
		buffer.copyToChannel(new Float32Array(samples), channel)
	);
	return { buffer, startSeconds: range.start };
}
