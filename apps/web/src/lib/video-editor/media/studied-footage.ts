/** What `media_parts` already found in recordings; nothing is decoded here. */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { analysisJobKey, loadPersistedAnalysis } from '#lib/editor-agent/analysis-jobs.ts';
import type { SourceMotionAnalysis } from './source-motion/source-motion';
import type { TimeRange } from './source-motion/motion-statistics';
import { MIN_STILL_SECONDS, stillStretches } from './source-motion/source-parts';

export interface StudiedRecording {
	/** Long stretches where almost nothing moves. */
	still: readonly TimeRange[];
	/** Parts where someone keeps moving the same way. */
	moving: readonly TimeRange[];
}

export type StudiedFootage = ReadonlyMap<string, StudiedRecording>;

export async function studiedFootage(files: readonly MediaMetadata[]): Promise<StudiedFootage> {
	const studied = new Map<string, StudiedRecording>();
	for (const media of files) {
		if (studied.has(media.id)) continue;
		const analysis = await loadPersistedAnalysis<SourceMotionAnalysis>(
			'media_parts',
			media.id,
			analysisJobKey(media)
		);
		if (!analysis) continue;
		studied.set(media.id, {
			still: stillStretches(analysis.parts, MIN_STILL_SECONDS),
			moving: analysis.parts.filter(({ kind }) => kind === 'steady')
		});
	}
	return studied;
}
