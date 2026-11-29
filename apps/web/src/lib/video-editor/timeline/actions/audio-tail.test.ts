import { beforeEach, describe, expect, it } from 'vitest';
import type { TimelineTrack } from '../../project/types';
import { commandHistory } from '../commands/command-store.svelte';
import { timelineStore } from '../stores/timeline-store.svelte';
import { trimAudioToPicture } from './audio-tail';

function track(id: string, kind: 'video' | 'audio', order: number): TimelineTrack {
	return {
		id,
		name: id,
		kind,
		height: 64,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order
	};
}

describe('trimAudioToPicture', () => {
	beforeEach(() => {
		commandHistory.clearHistory();
		timelineStore.setAll({
			fps: 30,
			currentFrame: 0,
			tracks: [track('v1', 'video', 0), track('a1', 'audio', 1)],
			items: [
				{
					id: 'talk',
					type: 'image',
					trackId: 'v1',
					from: 0,
					durationInFrames: 1050,
					label: 'Talk',
					mediaId: 'talk'
				},
				{
					id: 'music',
					type: 'audio',
					trackId: 'a1',
					from: 0,
					durationInFrames: 1800,
					label: 'Music',
					mediaId: 'music',
					sourceStart: 0,
					sourceEnd: 1800,
					sourceDuration: 1800
				},
				{
					id: 'sting',
					type: 'audio',
					trackId: 'a1',
					from: 1800,
					durationInFrames: 60,
					label: 'Sting',
					mediaId: 'sting',
					sourceStart: 0,
					sourceEnd: 60,
					sourceDuration: 60
				}
			]
		});
	});

	it('ends audio at the last frame of picture in one undo step', () => {
		expect(trimAudioToPicture()).toBe(true);
		expect(timelineStore.itemById.get('music')).toMatchObject({ from: 0, durationInFrames: 1050 });
		expect(timelineStore.itemById.has('sting')).toBe(false);
		expect(timelineStore.itemById.get('talk')?.durationInFrames).toBe(1050);

		commandHistory.undo();
		expect(timelineStore.itemById.get('music')?.durationInFrames).toBe(1800);
		expect(timelineStore.itemById.has('sting')).toBe(true);
		expect(trimAudioToPicture()).toBe(true);
		expect(trimAudioToPicture()).toBe(false);
	});
});
