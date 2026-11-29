import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types';
import { layeredTestTracks } from './layered-tracks.fixture';
import { colorClipAtFrame } from './color-mini-timeline';

const tracks = layeredTestTracks();
const [overlay, main, audio] = tracks;

function clip(id: string, extra: Partial<TimelineItem>): TimelineItem {
	return {
		id,
		label: id,
		type: 'video',
		trackId: main!.id,
		from: 0,
		durationInFrames: 100,
		...extra
	};
}

describe('Color page clip under the playhead', () => {
	it('picks the topmost picture under the playhead, skipping titles and sound', () => {
		const items = [
			clip('first', {}),
			clip('second', { from: 100 }),
			clip('title', { type: 'text', trackId: overlay!.id, from: 100 }),
			clip('broll', { type: 'image', trackId: overlay!.id, from: 150 }),
			clip('music', { type: 'audio', trackId: audio!.id, from: 0, durationInFrames: 400 })
		];
		expect(colorClipAtFrame(items, tracks, 120)?.id).toBe('second');
		expect(colorClipAtFrame(items, tracks, 160)?.id).toBe('broll');
		expect(colorClipAtFrame(items, tracks, 300)).toBeUndefined();
	});

	it('ignores clips on hidden tracks', () => {
		const hidden = tracks.map((track) =>
			track.id === overlay!.id ? { ...track, visible: false } : track
		);
		const items = [clip('base', {}), clip('hidden', { trackId: overlay!.id })];
		expect(colorClipAtFrame(items, hidden, 10)?.id).toBe('base');
	});
});
