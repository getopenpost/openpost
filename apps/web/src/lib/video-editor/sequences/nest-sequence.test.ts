import { beforeEach, expect, it } from 'vitest';
import { createEmptyTimeline } from '../project/defaults';
import { layeredTestTracks } from '../timeline/layered-tracks.fixture';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { sequenceStore } from './sequence-store.svelte';
import { createCompoundClip, nestSequence, nestSequenceOnExactTracks } from './sequence-actions';
import { mediaPool } from '../media/pool.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { commandHistory } from '../timeline/commands/command-store.svelte';
const tracks = layeredTestTracks();
beforeEach(() => {
	commandHistory.clearHistory();
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	sequenceStore.load(
		{
			...createEmptyTimeline(),
			tracks,
			compositions: [
				{
					id: 'saved',
					name: 'Saved block',
					fps: 25,
					width: 1920,
					height: 1080,
					durationInFrames: 250,
					tracks,
					transitions: [],
					items: [
						{
							id: 'title',
							trackId: tracks[0]!.id,
							type: 'text',
							from: 0,
							durationInFrames: 250,
							label: 'Title'
						},
						{
							id: 'sound',
							trackId: tracks[2]!.id,
							type: 'audio',
							mediaId: 'sound',
							from: 0,
							durationInFrames: 250,
							label: 'Sound'
						}
					]
				}
			]
		},
		{ width: 1920, height: 1080, fps: 30 }
	);
});
it('inserts a ten-second block at another frame rate without moving existing footage and undoes once', () => {
	timelineStore._addItem({
		id: 'footage-audio',
		trackId: tracks[2]!.id,
		type: 'audio',
		from: 0,
		durationInFrames: 900,
		label: 'Footage',
		mediaId: 'footage'
	});
	const ids = nestSequence('saved', 30);
	const inserted = timelineStore.items.filter((item) => ids.includes(item.id));
	expect(inserted.map((item) => item.durationInFrames)).toEqual([300, 300]);
	expect(timelineStore.itemById.get('footage-audio')?.from).toBe(0);
	commandHistory.undo();
	expect(timelineStore.items.map((item) => item.id)).toEqual(['footage-audio']);
});

it('accepts exact placement over a non-exclusive adjustment layer', () => {
	timelineStore._addItem({
		id: 'grade',
		trackId: tracks[0]!.id,
		type: 'adjustment',
		from: 0,
		durationInFrames: 300,
		label: 'Grade'
	});

	const ids = nestSequenceOnExactTracks('saved', 30, {
		visualTrackId: tracks[0]!.id,
		audioTrackId: tracks[2]!.id
	});

	expect(ids).toHaveLength(2);
	expect(timelineStore.tracks).toHaveLength(tracks.length);
});

function videoMedia(id: string, hasAudio: boolean): MediaMetadata {
	const media: MediaMetadata = {
		id,
		storageType: 'cloud',
		fileName: `${id}.mp4`,
		fileSize: 4,
		mimeType: 'video/mp4',
		duration: 10,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'h264',
		bitrate: 0,
		tags: [],
		hasAudio
	};
	return media;
}

it('nests a headline over silent b-roll as one video instance with no audio companion', () => {
	mediaPool.upsert(videoMedia('broll', false), 'ready');
	try {
		timelineStore._addItem({
			id: 'broll-item',
			trackId: tracks[1]!.id,
			type: 'video',
			mediaId: 'broll',
			from: 0,
			durationInFrames: 300,
			label: 'B-roll'
		});
		timelineStore._addItem({
			id: 'headline',
			trackId: tracks[0]!.id,
			type: 'text',
			from: 0,
			durationInFrames: 300,
			label: 'Headline'
		});

		const compositionId = createCompoundClip(['broll-item', 'headline']);

		const instances = timelineStore.items.filter((item) => item.compositionId === compositionId);
		expect(instances.map((item) => item.type)).toEqual(['composition']);
		expect(instances[0]?.linkedGroupId).toBeUndefined();
	} finally {
		mediaPool.remove('broll');
	}
});

it('keeps the audio companion when nested footage has sound', () => {
	mediaPool.upsert(videoMedia('talk', true), 'ready');
	try {
		timelineStore._addItem({
			id: 'talk-item',
			trackId: tracks[1]!.id,
			type: 'video',
			mediaId: 'talk',
			from: 0,
			durationInFrames: 300,
			label: 'Talk'
		});

		const compositionId = createCompoundClip(['talk-item']);

		const types = timelineStore.items
			.filter((item) => item.compositionId === compositionId)
			.map((item) => item.type)
			.toSorted();
		expect(types).toEqual(['audio', 'composition']);
	} finally {
		mediaPool.remove('talk');
	}
});
