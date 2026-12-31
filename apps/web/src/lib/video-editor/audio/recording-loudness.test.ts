import { expect, it } from 'vitest';
import type { TimelineItem } from '../project/types';
import { recordingLoudness } from './recording-loudness';

function piece(id: string, seconds: number, measuredLufs?: number, mediaId = 'talk'): TimelineItem {
	return {
		id,
		label: id,
		type: 'video',
		trackId: 'v1',
		mediaId,
		from: 0,
		durationInFrames: seconds * 30,
		audioLoudness: { targetLufs: -14, ceilingDb: -1, measuredLufs }
	};
}

it('ignores a noise between sentences when it sets the level of a recording', () => {
	const levels = recordingLoudness([
		piece('first', 10, -36),
		piece('second', 10, -36),
		piece('noise', 3, -52),
		piece('music', 5, -20, 'song')
	]);
	for (const id of ['first', 'second', 'noise']) expect(levels.get(id)).toBeCloseTo(-36, 6);
	expect(levels.get('music')).toBeCloseTo(-20, 6);
});

it('waits until half of a recording is measured, then covers the pieces a new cut made', () => {
	expect(recordingLoudness([piece('noise', 3, -52), piece('voice', 20)]).size).toBe(0);
	const levels = recordingLoudness([piece('voice', 20, -36), piece('new', 5)]);
	expect(levels.get('new')).toBeCloseTo(-36, 6);
});
