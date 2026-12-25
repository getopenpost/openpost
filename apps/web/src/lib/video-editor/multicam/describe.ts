import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { runSeconds, runTimes } from './auto-cuts';
import { cameraRun, type CameraRun } from './multicam-actions';

export function roundSeconds(seconds: number): number {
	return Math.round(seconds * 1000) / 1000;
}

/** The group as an agent needs it to decide the next cut. Times count from the start of the run. */
function describe(run: CameraRun) {
	const fps = timelineStore.fps;
	const timeAt = runTimes(run);
	const start = timeAt(0) ?? 0;
	const pieces = run.pieces.map((piece) => ({
		item_id: piece.id,
		at: roundSeconds((piece.from - run.from) / fps),
		seconds: roundSeconds(piece.durationInFrames / fps),
		angle: run.group.angles.find((angle) => angle.id === piece.multicam?.angleId)?.number ?? null
	}));
	return {
		item_id: run.pieces[0]!.id,
		seconds: roundSeconds(runSeconds(run)),
		angles: run.group.angles.map((angle) => ({
			number: angle.number,
			name: angle.name,
			picture: angle.picture,
			recorded: angle.windows.map((window) => ({
				media_id: window.item.mediaId,
				from: roundSeconds(window.start - start),
				to: roundSeconds(window.end - start)
			}))
		})),
		sound: run.group.angles.find((angle) => angle.id === run.group.soundId)?.name ?? null,
		piece_count: pieces.length,
		pieces: pieces.slice(0, 200)
	};
}

export function describeCameras(clipId: string) {
	const run = cameraRun(clipId);
	return run ? describe(run) : {};
}
