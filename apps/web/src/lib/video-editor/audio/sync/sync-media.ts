import { mediaPool } from '../../media/pool.svelte';
import { resolveMediaBlob } from '../../media/resolve-media-blob';
import { runAnalysisWorker } from '../../media/analysis-worker-client';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { matchKey, readFeatures, readMatch, storeFeatures, storeMatch } from './feature-cache';
import type { FeaturesResult } from './features.worker';
import type { MatchRequest } from './match.worker';
import type { MatchedRecordings } from './match-recordings';
import type { SyncMediaInput } from './types';

/** Decoding is the slow part, and each decoder already uses more than one core. */
const PARALLEL_FILES = 3;
/** Listening takes most of a first run. */
const LISTENING_SHARE = 0.85;

async function listen(
	media: MediaMetadata,
	blob: Blob,
	signal: AbortSignal,
	onProgress: (value: number) => void
): Promise<FeaturesResult> {
	const stored = await readFeatures(media);
	if (stored !== undefined) return stored;
	const features = await runAnalysisWorker<{ blob: Blob }, FeaturesResult>(
		() => new Worker(new URL('./features.worker.ts', import.meta.url), { type: 'module' }),
		{ blob },
		'Sound sync',
		{ signal, onProgress }
	);
	await storeFeatures(media, features);
	return features;
}

/**
 * Places files on one shared clock by their sound. Files nothing connects to
 * the main set come back as `unmatched`; sets that only match among themselves
 * are also listed in `otherGroups`.
 */
export async function syncMediaBySound(input: SyncMediaInput): Promise<MatchedRecordings> {
	// Sorted, so the same files give the same answer however they were chosen.
	const ids = [...new Set(input.mediaIds)];
	const media = ids.toSorted().map((id) => {
		const found = mediaPool.get(id);
		if (!found) throw new Error(`Media ${id} is not in this project`);
		return found;
	});
	if (media.length === 0) throw new Error('Choose media to sync');
	const key = await matchKey(media);
	input.signal?.throwIfAborted();
	const inOrder = (result: MatchedRecordings): MatchedRecordings => ({
		...result,
		sources: result.sources.toSorted(
			(left, right) => ids.indexOf(left.mediaId) - ids.indexOf(right.mediaId)
		)
	});
	const known = await readMatch(key);
	if (known) {
		input.onProgress?.(1);
		return inOrder(known);
	}

	// One failure stops the other files too.
	const failed = new AbortController();
	const signal = input.signal ? AbortSignal.any([input.signal, failed.signal]) : failed.signal;
	const progress = media.map(() => 0);
	const report = (index: number, value: number) => {
		progress[index] = value;
		const total = progress.reduce((sum, part) => sum + part, 0) / progress.length;
		input.onProgress?.(total * LISTENING_SHARE);
	};
	const recordings: MatchRequest['recordings'] = [];
	let next = 0;
	const work = async () => {
		while (next < media.length) {
			const index = next++;
			const item = media[index]!;
			const blob = await resolveMediaBlob(item, { signal });
			const features = await listen(item, blob, signal, (value) => report(index, value));
			recordings[index] = { mediaId: item.id, blob, features, recordedAt: item.recordedAt };
			report(index, 1);
		}
	};
	try {
		await Promise.all(Array.from({ length: Math.min(PARALLEL_FILES, media.length) }, work));
		const result = await runAnalysisWorker<MatchRequest, MatchedRecordings>(
			() => new Worker(new URL('./match.worker.ts', import.meta.url), { type: 'module' }),
			{ recordings },
			'Sound sync',
			{
				signal,
				onProgress: (value) => input.onProgress?.(LISTENING_SHARE + value * (1 - LISTENING_SHARE))
			}
		);
		await storeMatch(key, result);
		input.onProgress?.(1);
		return inOrder(result);
	} catch (error) {
		failed.abort();
		throw error;
	}
}
