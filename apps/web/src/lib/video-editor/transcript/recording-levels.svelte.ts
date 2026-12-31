/**
 * How loud each recording is, measured once and kept in browser storage: an hour of sound takes
 * twenty seconds to read. Pauses and cut edges are read from it.
 * While it is unknown, cleanup works with the coarser quiet ranges kept beside the transcript.
 */
import { measureAudioLevels } from '@openpost/editor-shared/audio';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { isAbortError } from '#lib/errors.ts';
import { readOpfsBlob, removeOpfsEntry, writeOpfsBlob } from '../media/opfs-cache';
import { mediaPool } from '../media/pool.svelte';
import { resolveMediaBlob } from '../media/resolve-media-blob';
import { mediaMeasurementFingerprint } from '../timeline/check-measurements-state';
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

const STORE = 'recording-levels';

/** Where a recording is measured, and where its levels are kept. */
interface LevelsSource {
	measure: (media: MediaMetadata) => ReturnType<typeof measureAudioLevels>;
	read: typeof readOpfsBlob;
	write: typeof writeOpfsBlob;
	remove: typeof removeOpfsEntry;
}

const browser: LevelsSource = {
	measure: async (media) => measureAudioLevels(await resolveMediaBlob(media)),
	read: readOpfsBlob,
	write: writeOpfsBlob,
	remove: removeOpfsEntry
};

/** Seconds per level, then the levels, of the file as it is now. */
async function storedLevels(
	media: MediaMetadata,
	source: LevelsSource
): Promise<SoundLevels | null> {
	const blob = await source.read(STORE, media.id, mediaMeasurementFingerprint(media));
	if (!blob || blob.size < 12 || blob.size % 4 !== 0) return null;
	const [step] = new Float64Array(await blob.slice(0, 8).arrayBuffer());
	return step! > 0 ? soundLevels(new Float32Array(await blob.slice(8).arrayBuffer()), step!) : null;
}

async function storeLevels(
	media: MediaMetadata,
	{ levels, step }: Awaited<ReturnType<LevelsSource['measure']>>,
	source: LevelsSource
) {
	await source.remove(STORE, media.id);
	await source.write(
		STORE,
		media.id,
		mediaMeasurementFingerprint(media),
		new Blob([Float64Array.of(step), levels.slice()])
	);
}

/** Measure the recordings that have no levels yet. Concurrent callers share one decode. */
export async function loadRecordingLevels(
	mediaIds: Iterable<string>,
	source: LevelsSource = browser
): Promise<void> {
	await Promise.all(
		[...new Set(mediaIds)].map((mediaId) => {
			const media = mediaPool.get(mediaId);
			if (!media || current(mediaId)) return;
			const running = measuring.get(mediaId);
			if (running) return running;
			const job = (async () => {
				let levels: SoundLevels | null = null;
				try {
					levels = await storedLevels(media, source).catch(() => null);
					if (!levels) {
						const heard = await source.measure(media);
						levels = soundLevels(heard.levels, heard.step);
						// Without storage the next session measures again.
						void storeLevels(media, heard, source).catch(() => undefined);
					}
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
