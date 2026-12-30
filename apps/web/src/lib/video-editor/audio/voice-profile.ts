/**
 * Listens to moments spread over a recording and works out what `VoiceStage` needs to know: the
 * sound of the room, how loud ordinary speech is and how sharp its "s" sounds are. The result
 * depends only on the recording, so preview, export and every clip cut from it agree.
 */
import { RoomMeter } from './room-meter';
import { downmixToOutputChannels } from './sample-rate-converter';
import { BlockLevels } from './voice-clicks';
import type { VoiceProfile } from './voice-stage';
import { VoiceSpectrum } from './voice-spectrum';

/** Enough to meet pauses and speech anywhere in a long recording, read in about a second. */
const LISTEN_MOMENTS = 24;
const LISTEN_SECONDS = 4;
const QUIET_SHARE = 0.1;
/** Digital silence says nothing about the room. */
const SILENT_POWER = 1e-9;
const ROOM_MIN_SECONDS = 0.35;
const ROOM_MAX_SECONDS = 2;
const ROOM_BLOCK_SECONDS = 0.05;

export interface ListenedMoment {
	startSeconds: number;
	samples: Float32Array;
}

/** Source seconds to listen to, spread evenly over a recording. */
export function listeningMoments(durationSeconds: number): { start: number; end: number }[] {
	if (durationSeconds <= LISTEN_MOMENTS * LISTEN_SECONDS)
		return [{ start: 0, end: durationSeconds }];
	const step = durationSeconds / LISTEN_MOMENTS;
	return Array.from({ length: LISTEN_MOMENTS }, (_, index) => {
		const start = step * index + (step - LISTEN_SECONDS) / 2;
		return { start, end: start + LISTEN_SECONDS };
	});
}

const mean = (values: readonly number[]) =>
	values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
const quantile = (sorted: readonly number[], share: number) =>
	sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;

/** Level of the quietest stretches. Single blocks of noise vary too much to compare. */
function quietLevel(levels: readonly number[], blocksPerStretch: number): number {
	const stretches: number[] = [];
	for (let start = 0; start + blocksPerStretch <= levels.length; start += blocksPerStretch) {
		const level = mean(levels.slice(start, start + blocksPerStretch));
		if (level > 0) stretches.push(level);
	}
	return quantile(
		stretches.toSorted((left, right) => left - right),
		QUIET_SHARE
	);
}

/** The longest stretch where every short block stays about as quiet as the room. */
function steadyRoom(
	moments: readonly ListenedMoment[],
	sampleRate: number
): VoiceProfile['room'] | undefined {
	const size = Math.round(ROOM_BLOCK_SECONDS * sampleRate);
	const levels = moments.map(({ samples }) =>
		Array.from({ length: Math.floor(samples.length / size) }, (_, block) => {
			let energy = 0;
			for (let i = block * size; i < (block + 1) * size; i++) energy += samples[i]! ** 2;
			return energy / size;
		})
	);
	const heard = levels
		.flat()
		.filter((level) => level > SILENT_POWER / 1000)
		.toSorted((left, right) => left - right);
	const limit = quantile(heard, QUIET_SHARE) * 2;
	let best: { moment: number; from: number; to: number } | undefined;
	levels.forEach((blocks, moment) => {
		let from = 0;
		for (let block = 0; block <= blocks.length; block++) {
			const level = blocks[block];
			if (level !== undefined && level <= limit && level > SILENT_POWER / 1000) continue;
			if (block - from > (best ? best.to - best.from : 0)) best = { moment, from, to: block };
			from = block + 1;
		}
	});
	if (!best) return undefined;
	// The first and last block can hold the end of a word or the start of the next.
	const start = moments[best.moment]!.startSeconds + (best.from + 1) * ROOM_BLOCK_SECONDS;
	const seconds = (best.to - best.from - 2) * ROOM_BLOCK_SECONDS;
	if (seconds < ROOM_MIN_SECONDS) return undefined;
	return { start, end: start + Math.min(ROOM_MAX_SECONDS, seconds) };
}

/** Undefined for a recording without sound. */
export function describeVoice(
	moments: readonly ListenedMoment[],
	sampleRate: number
): VoiceProfile | undefined {
	const frames: { powers: Float64Array; loudness: number; sibilance: number }[] = [];
	const blocks: BlockLevels[] = [];
	const room = new RoomMeter(sampleRate);
	for (const { samples } of moments) {
		const spectrum = new VoiceSpectrum(1, sampleRate);
		const unchanged = new Float64Array(spectrum.bandCount).fill(1);
		spectrum.process([samples], false, (powers) => {
			frames.push({
				powers: powers.slice(),
				loudness: spectrum.loudness(powers),
				sibilance: spectrum.sibilance(powers)
			});
			return unchanged;
		});
		const levels = new BlockLevels(sampleRate);
		levels.read(samples, samples, samples.length);
		blocks.push(levels);
		room.push([samples]);
	}
	const heard = frames
		.filter((frame) => frame.loudness > SILENT_POWER)
		.toSorted((left, right) => left.loudness - right.loudness);
	if (heard.length === 0) return undefined;
	const quiet = heard.slice(0, Math.max(1, Math.floor(heard.length * QUIET_SHARE)));
	const gate = mean(heard.map((frame) => frame.loudness)) / 10;
	const speaking = heard.filter((frame) => frame.loudness >= gate);
	const speech = mean(speaking.map((frame) => frame.loudness));
	// Where nothing is quieter than the voice there is no room to hear, only voice to keep.
	const roomKnown = mean(quiet.map((frame) => frame.loudness)) < speech / 30;
	const stretch = Math.round((ROOM_BLOCK_SECONDS * sampleRate) / BlockLevels.size);
	return {
		noise: Array.from({ length: heard[0]!.powers.length }, (_, band) =>
			roomKnown ? mean(quiet.map((frame) => frame.powers[band]!)) : 0
		),
		speech,
		sibilance: quantile(
			speaking.map((frame) => frame.sibilance).toSorted((left, right) => left - right),
			0.9
		),
		roomLevels: {
			hiss: roomKnown
				? quietLevel(
						blocks.flatMap((levels) => levels.hiss),
						stretch
					)
				: 0,
			full: roomKnown
				? quietLevel(
						blocks.flatMap((levels) => levels.full),
						stretch
					)
				: 0
		},
		roomBelowVoiceDb: room.belowVoiceDb(),
		room: roomKnown ? steadyRoom(moments, sampleRate) : undefined
	};
}

interface VoiceSource {
	read(
		startSeconds: number,
		endSeconds: number,
		maxEndSeconds?: number
	): Promise<{ channels: Float32Array[]; sampleRate: number }>;
	duration(): Promise<number>;
	close(): Promise<void>;
}

/** Results by recording. Media keep their id for as long as their content is the same. */
const profiles = new Map<string, VoiceProfile | null>();
const inFlightProfiles = new Map<string, Promise<VoiceProfile | undefined>>();

export function voiceProfileCacheKey(
	mediaId: string,
	audioStreamIndex: number | undefined
): string {
	return `${mediaId}\u0000${audioStreamIndex ?? ''}`;
}

export function getCachedVoiceProfile(
	mediaId: string,
	audioStreamIndex?: number
): VoiceProfile | null | undefined {
	return profiles.get(voiceProfileCacheKey(mediaId, audioStreamIndex));
}

export function seedVoiceProfile(
	mediaId: string,
	audioStreamIndex: number | undefined,
	profile: VoiceProfile | null
): void {
	profiles.set(voiceProfileCacheKey(mediaId, audioStreamIndex), profile);
}

/** Listens to a recording once; later calls answer from memory. */
export async function voiceProfileOf(
	mediaId: string,
	audioStreamIndex: number | undefined,
	open: () => Promise<VoiceSource>
): Promise<VoiceProfile | undefined> {
	const key = voiceProfileCacheKey(mediaId, audioStreamIndex);
	const known = profiles.get(key);
	if (known !== undefined) return known ?? undefined;
	const pending = inFlightProfiles.get(key);
	if (pending) return pending;
	const task = (async () => {
		const source = await open();
		try {
			const moments: ListenedMoment[] = [];
			let sampleRate = 0;
			for (const { start, end } of listeningMoments(await source.duration())) {
				const decoded = await source.read(start, end, end);
				if (!decoded.channels[0]?.length) continue;
				sampleRate = decoded.sampleRate;
				const [left, right] = downmixToOutputChannels(decoded.channels, 2);
				moments.push({
					startSeconds: start,
					samples: left!.map((sample, index) => (sample + right![index]!) / 2)
				});
			}
			const profile = moments.length > 0 ? describeVoice(moments, sampleRate) : undefined;
			profiles.set(key, profile ?? null);
			return profile;
		} finally {
			await source.close();
		}
	})();
	inFlightProfiles.set(key, task);
	try {
		return await task;
	} finally {
		if (inFlightProfiles.get(key) === task) inFlightProfiles.delete(key);
	}
}

export function forgetVoiceProfiles(): void {
	profiles.clear();
	inFlightProfiles.clear();
}
