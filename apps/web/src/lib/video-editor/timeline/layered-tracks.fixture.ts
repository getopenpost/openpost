import type { TimelineTrack } from '../project/types';

/** Test fixture: an overlay visual track above V1 and one audio track. */
export function layeredTestTracks(): TimelineTrack[] {
	const base = { locked: false, visible: true, muted: false, solo: false, height: 44 };
	return [
		{ ...base, id: 'track-video-overlay', name: 'Visual 2', kind: 'video', order: 0 },
		{ ...base, id: 'track-video-main', name: 'Visual 1', kind: 'video', order: 1 },
		{ ...base, id: 'track-audio', name: 'Audio 1', kind: 'audio', volume: 1, order: 2 }
	];
}
