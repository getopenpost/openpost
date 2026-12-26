/** Still stretches of recordings that `media_parts` already split; nothing is decoded here. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { analysisJobKey, loadPersistedAnalysis } from '#lib/editor-agent/analysis-jobs.ts';
import type { SourceMotionAnalysis } from './source-motion/source-motion';
import type { TimeRange } from './source-motion/motion-statistics';
import { MIN_STILL_SECONDS, stillStretches } from './source-motion/source-parts';

export type KnownStillFootage = ReadonlyMap<string, readonly TimeRange[]>;

export async function knownStillFootage(
	files: readonly MediaMetadata[]
): Promise<KnownStillFootage> {
	const still = new Map<string, readonly TimeRange[]>();
	for (const media of files) {
		if (still.has(media.id)) continue;
		const analysis = await loadPersistedAnalysis<SourceMotionAnalysis>(
			'media_parts',
			media.id,
			analysisJobKey(media)
		);
		still.set(media.id, analysis ? stillStretches(analysis.parts, MIN_STILL_SECONDS) : []);
	}
	return still;
}
