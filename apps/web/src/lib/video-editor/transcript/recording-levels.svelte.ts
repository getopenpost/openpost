/**
 * How loud each recording is, measured once per session. Pauses and cut edges are read from it.
 * While it is unknown, cleanup works with the coarser quiet ranges kept beside the transcript.
 */
import { measureAudioLevels } from '@openpost/editor-shared/audio';
import { isAbortError } from '#lib/errors.ts';
import { mediaPool } from '../media/pool.svelte';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import { soundLevels, type SoundLevels } from './sound-levels';

interface Measured {
	/** A linked file saved again is another recording. */
	fileSize: number | undefined;
	levels: SoundLevels | null;
}

let measured = $state.raw<Record<string, Measured>>({});
const measuring = new Map<string, Promise<void>>();

function current(mediaId: string): Measured | undefined {
	const known = measured[mediaId];
	return known && known.fileSize === mediaPool.get(mediaId)?.fileSize ? known : undefined;
}

/** Levels of a recording, or undefined while they are not known. Reactive. */
export function recordingLevels(mediaId: string): SoundLevels | undefined {
	return current(mediaId)?.levels ?? undefined;
}

/** Whether measuring could still tell more about a recording. Reactive. */
export function levelsPending(mediaId: string): boolean {
	return !current(mediaId) && !!mediaPool.get(mediaId);
}

/** Measure the recordings that have no levels yet. Concurrent callers share one decode. */
export async function loadRecordingLevels(mediaIds: Iterable<string>): Promise<void> {
	await Promise.all(
		[...new Set(mediaIds)].map((mediaId) => {
			const media = mediaPool.get(mediaId);
			if (!media || current(mediaId)) return;
			const running = measuring.get(mediaId);
			if (running) return running;
			const job = (async () => {
				let levels: SoundLevels | null = null;
				try {
					const heard = await measureAudioLevels(await resolveMediaBlob(media));
					levels = soundLevels(heard.levels, heard.step);
				} catch (error) {
					if (isAbortError(error)) return;
				} finally {
					measuring.delete(mediaId);
				}
				measured = { ...measured, [mediaId]: { fileSize: media.fileSize, levels } };
			})();
			measuring.set(mediaId, job);
			return job;
		})
	);
}

export function __setRecordingLevelsForTesting(mediaId: string, levels: SoundLevels | null): void {
	const { [mediaId]: _known, ...others } = measured;
	measured = levels
		? { ...others, [mediaId]: { fileSize: mediaPool.get(mediaId)?.fileSize, levels } }
		: others;
}
