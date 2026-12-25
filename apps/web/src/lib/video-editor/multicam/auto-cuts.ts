/** Turns sound into camera cuts for one run of pieces. Reads files; changes nothing. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { beatDetectionService } from '../audio/beat-detection/beat-detection-service.svelte';
import { runAnalysisWorker } from '../media/analysis-worker-client';
import { mediaPool } from '../media/pool.svelte';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { fileTimeAt, groupTimeAt, windowAt, type GroupAngle } from './angles';
import { LEVEL_STEP_SECONDS, type MicrophoneLevels } from './auto-switch';
import type { MicrophoneLevelsRequest } from './microphone-levels.worker';
import { angleHasSound, pieceTiming, type CameraRun } from './multicam-actions';

export interface AutoCutOptions {
	signal: AbortSignal;
	onProgress: (progress: number) => void;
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

async function anglesLevels(
	angle: GroupAngle,
	times: ReadonlyArray<number | null>,
	options: AutoCutOptions
): Promise<Array<number | null>> {
	const levels: Array<number | null> = times.map(() => null);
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
		const measured = await runAnalysisWorker<MicrophoneLevelsRequest, number[]>(
			() =>
				new Worker(new URL('./microphone-levels.worker.ts', import.meta.url), { type: 'module' }),
			{ blob: await resolveMediaBlob(media), startSeconds, endSeconds },
			'Sound comparison',
			options
		);
		for (const { step, file } of steps)
			levels[step] = measured[Math.floor((file - startSeconds) / LEVEL_STEP_SECONDS)] ?? null;
	}
	return levels;
}

/** What each camera's own microphone heard, on the clock of the run. */
export async function microphonesOf(
	run: CameraRun,
	options: AutoCutOptions
): Promise<MicrophoneLevels[]> {
	const timeAt = runTimes(run);
	const times = Array.from(
		{ length: Math.floor(runSeconds(run) / LEVEL_STEP_SECONDS) },
		(_, step) => timeAt((step + 0.5) * LEVEL_STEP_SECONDS)
	);
	const angles = run.group.angles.filter((angle) => angle.picture && angleHasSound(angle));
	const microphones: MicrophoneLevels[] = [];
	for (const [index, angle] of angles.entries())
		microphones.push({
			angleId: angle.id,
			levels: await anglesLevels(angle, times, {
				signal: options.signal,
				onProgress: (progress) => options.onProgress((index + progress) / angles.length)
			})
		});
	return microphones;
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
