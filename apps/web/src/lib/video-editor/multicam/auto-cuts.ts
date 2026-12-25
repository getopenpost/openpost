/** Turns sound into camera cuts for one run of pieces. Reads files; changes nothing. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { beatDetectionService } from '../audio/beat-detection/beat-detection-service.svelte';
import { runAnalysisWorker } from '../media/analysis-worker-client';
import { mediaPool } from '../media/pool.svelte';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { fileTimeAt, groupTimeAt, windowAt, type GroupAngle } from './angles';
import { LEVEL_STEP_SECONDS, type MicrophoneLevels } from './auto-switch';
import type { MicrophoneLevelsRequest, MicrophoneLevelsResult } from './microphone-levels.worker';
import { angleHasSound, pieceTiming, type CameraRun } from './multicam-actions';

export interface AutoCutOptions {
	signal: AbortSignal;
	onProgress: (progress: number) => void;
}

export interface SpeakerSourceMapping {
	angleId: string;
	sourceAngleId: string;
	channel?: number;
}

export interface MicrophonesConfig {
	/** Wide-shot angle id: excluded from speaker-mic competition unless mapped explicitly. */
	wideId?: string;
	/** Optional explicit mapping of camera angles to audio tracks / channels. */
	speakers?: readonly SpeakerSourceMapping[];
}

/** Group time at a second of the run. Pieces can come from different moments after a trim. */
export function runTimes(run: CameraRun): (at: number) => number | null {
	const fps = timelineStore.fps;
	const pieces = run.pieces.flatMap((piece) => {
		const clock = pieceTiming(piece, run.group);
		return clock ? [{ piece, clock }] : [];
	});
	return (at) => {
		const frame = run.from + at * fps;
		const found = pieces.find(
			({ piece }) => frame >= piece.from && frame < piece.from + piece.durationInFrames
		);
		return found ? groupTimeAt(found.clock, frame, fps) : null;
	};
}

export function runSeconds(run: CameraRun): number {
	return (run.to - run.from) / timelineStore.fps;
}

function runSampleTimes(run: CameraRun): Array<number | null> {
	const timeAt = runTimes(run);
	return Array.from({ length: Math.floor(runSeconds(run) / LEVEL_STEP_SECONDS) }, (_, step) =>
		timeAt((step + 0.5) * LEVEL_STEP_SECONDS)
	);
}

async function angleChannelLevels(
	angle: GroupAngle,
	times: ReadonlyArray<number | null>,
	channel: number | 'all',
	options: AutoCutOptions
): Promise<Array<Array<number | null>>> {
	const resultChannels: Array<Array<number | null>> = [];
	for (const window of angle.windows) {
		const steps = times.flatMap((time, step) =>
			time !== null && windowAt({ windows: [window] }, time)
				? [{ step, file: fileTimeAt(window, time) }]
				: []
		);
		const media = window.item.mediaId ? mediaPool.get(window.item.mediaId) : undefined;
		if (steps.length === 0 || !media) continue;
		const startSeconds = steps.reduce((least, { file }) => Math.min(least, file), Infinity);
		const endSeconds =
			steps.reduce((most, { file }) => Math.max(most, file), 0) + LEVEL_STEP_SECONDS;
		const measured = await runAnalysisWorker<MicrophoneLevelsRequest, MicrophoneLevelsResult>(
			() =>
				new Worker(new URL('./microphone-levels.worker.ts', import.meta.url), { type: 'module' }),
			{ blob: await resolveMediaBlob(media), startSeconds, endSeconds, channel },
			'Sound comparison',
			options
		);
		const channelArrays = measured;
		if (resultChannels.length < channelArrays.length) {
			while (resultChannels.length < channelArrays.length) {
				resultChannels.push(times.map(() => null));
			}
		}
		for (let ch = 0; ch < channelArrays.length; ch++) {
			const dest = resultChannels[ch]!;
			const src = channelArrays[ch]!;
			for (const { step, file } of steps) {
				dest[step] = src[Math.floor((file - startSeconds) / LEVEL_STEP_SECONDS)] ?? null;
			}
		}
	}
	return resultChannels.length > 0 ? resultChannels : [times.map(() => null)];
}

/**
 * Measures what each speaker's microphone or audio track heard on the clock of the run.
 * Excludes the wide angle from speaker competition, and pairs separate audio-only mic
 * tracks to speaker cameras when cameras themselves do not have separate microphones.
 */
export async function microphonesOf(
	run: CameraRun,
	options: AutoCutOptions,
	config: MicrophonesConfig = {}
): Promise<MicrophoneLevels[]> {
	const times = runSampleTimes(run);
	const byId = new Map(run.group.angles.map((angle) => [angle.id, angle]));

	let mappings: SpeakerSourceMapping[];
	if (config.speakers && config.speakers.length > 0) {
		mappings = [...config.speakers];
	} else {
		const speakerPictures = run.group.angles.filter(
			(angle) => angle.picture && angle.id !== config.wideId
		);
		const audiblePictures = speakerPictures.filter(angleHasSound);
		const audioOnly = run.group.angles.filter((angle) => !angle.picture && angleHasSound(angle));
		if (audiblePictures.length >= 2) {
			mappings = audiblePictures.map((angle) => ({
				angleId: angle.id,
				sourceAngleId: angle.id,
				channel: 0
			}));
		} else if (audioOnly.length >= 2 && speakerPictures.length >= 2) {
			const count = Math.min(speakerPictures.length, audioOnly.length);
			mappings = Array.from({ length: count }, (_, index) => ({
				angleId: speakerPictures[index]!.id,
				sourceAngleId: audioOnly[index]!.id,
				channel: 0
			}));
		} else {
			mappings = [];
		}
	}

	const microphones: MicrophoneLevels[] = [];
	for (const [index, mapping] of mappings.entries()) {
		const sourceAngle = byId.get(mapping.sourceAngleId);
		if (!sourceAngle || !angleHasSound(sourceAngle)) continue;
		const [levels] = await angleChannelLevels(sourceAngle, times, mapping.channel ?? 0, {
			signal: options.signal,
			onProgress: (progress) => options.onProgress((index + progress) / mappings.length)
		});
		microphones.push({ angleId: mapping.angleId, levels: levels ?? times.map(() => null) });
	}
	return microphones;
}

/**
 * Fallback for stereo or multi-channel split recordings (for example Speaker 1 on Left,
 * Speaker 2 on Right of one shared audio track): measures loudness per channel and pairs
 * each channel with a speaker camera angle.
 */
export async function channelMicrophonesOf(
	run: CameraRun,
	options: AutoCutOptions,
	config: Pick<MicrophonesConfig, 'wideId'> = {}
): Promise<MicrophoneLevels[]> {
	const speakerPictures = run.group.angles.filter(
		(angle) => angle.picture && angle.id !== config.wideId
	);
	if (speakerPictures.length < 2) return [];

	const soundAngle =
		run.group.angles.find((angle) => angle.id === run.group.soundId && angleHasSound(angle)) ??
		run.group.angles.find((angle) => !angle.picture && angleHasSound(angle)) ??
		run.group.angles.find(angleHasSound);
	if (!soundAngle) return [];

	const times = runSampleTimes(run);
	const channels = await angleChannelLevels(soundAngle, times, 'all', options);
	if (channels.length < 2) return [];

	const count = Math.min(speakerPictures.length, channels.length);
	return Array.from({ length: count }, (_, index) => ({
		angleId: speakerPictures[index]!.id,
		levels: channels[index]!
	}));
}

/** Seconds of the run on which the beats of the chosen sound fall. */
export async function beatsOf(run: CameraRun, signal: AbortSignal): Promise<number[]> {
	const sound = run.group.angles.find((angle) => angle.id === run.group.soundId);
	const fps = timelineStore.fps;
	const found: number[] = [];
	const sources = new Map<string, MediaMetadata>();
	for (const { item } of sound?.windows ?? []) {
		const media = item.mediaId ? mediaPool.get(item.mediaId) : undefined;
		if (media) sources.set(media.id, media);
	}
	for (const media of sources.values()) {
		const { beats } = await beatDetectionService.analyzeMedia(media, signal);
		for (const window of sound!.windows.filter(({ item }) => item.mediaId === media.id)) {
			for (const beat of beats) {
				const time = window.start + (beat.time - window.fileStart) / window.rate;
				if (time < window.start || time >= window.end) continue;
				for (const piece of run.pieces) {
					const clock = pieceTiming(piece, run.group);
					if (!clock) continue;
					const frame = piece.from + ((time - clock.start) / clock.rate) * fps;
					if (frame >= piece.from && frame < piece.from + piece.durationInFrames)
						found.push((frame - run.from) / fps);
				}
			}
		}
	}
	return found.toSorted((left, right) => left - right);
}
