import { expect, it, beforeEach, describe } from 'vitest';
import { COMPOSITION_CONTROLS_VERSION, type TimelineItem } from '../project/types';
import {
	applyCompositionControlOverrides,
	compositionControlUnavailableReason,
	getCompositionControlCandidates,
	sanitizeCompositionControlSchema
} from './composition-controls';
import { createEmptyTimeline } from '../project/defaults';
import { layeredTestTracks } from '../timeline/layered-tracks.fixture';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { sequenceStore } from './sequence-store.svelte';
import { createCompoundClip, nestSequence, nestSequenceOnExactTracks } from './sequence-actions';
import { mediaPool } from '../media/pool.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { resizeReusableBlock, reusableBlockHold } from './reusable-block';

describe('composition fields', () => {
	const lowerThird: TimelineItem = {
		id: 'lower-third',
		type: 'text',
		trackId: 'track-video-main',
		label: 'Lower Third',
		from: 0,
		durationInFrames: 90,
		color: '#f9fafb',
		textSpans: [
			{ text: 'Name', fontWeight: 700 },
			{ text: 'Role or subtitle', color: '#cbd5e1' }
		]
	};

	it('publishes each line of a two-line text template as its own field', () => {
		const text = getCompositionControlCandidates([lowerThird]).filter(
			(candidate) => candidate.property === 'text.text'
		);
		expect(text.map((candidate) => [candidate.spanIndex, candidate.defaultValue])).toEqual([
			[0, 'Name'],
			[1, 'Role or subtitle']
		]);
		expect(compositionControlUnavailableReason(lowerThird)).toBeNull();
	});

	it('fills one line of a placed template and leaves the other line as authored', () => {
		const schema = sanitizeCompositionControlSchema(
			{
				version: COMPOSITION_CONTROLS_VERSION,
				controls: [
					{
						id: 'role',
						name: 'Role',
						targetItemId: 'lower-third',
						property: 'text.text',
						kind: 'text',
						spanIndex: 1
					},
					{
						id: 'role-color',
						name: 'Role color',
						targetItemId: 'lower-third',
						property: 'text.color',
						kind: 'color',
						spanIndex: 1
					}
				]
			},
			[lowerThird]
		);
		expect(schema?.controls.map((control) => control.defaultValue)).toEqual([
			'Role or subtitle',
			'#cbd5e1'
		]);
		const [resolved] = applyCompositionControlOverrides([lowerThird], schema, {
			role: 'Head of Product',
			'role-color': '#facc15'
		});
		expect(resolved?.textSpans).toEqual([
			{ text: 'Name', fontWeight: 700 },
			{ text: 'Head of Product', color: '#facc15' }
		]);
	});

	it('says why a layer has nothing to publish', () => {
		const gradient: TimelineItem = {
			id: 'card',
			type: 'shape',
			trackId: 'track-video-main',
			label: 'Card',
			from: 0,
			durationInFrames: 30,
			fillType: 'linear'
		};
		expect(compositionControlUnavailableReason(gradient)).toBe('gradient');
		expect(
			compositionControlUnavailableReason({ ...gradient, id: 'clip', type: 'video', label: 'Clip' })
		).toBe('layer-type');
	});
});

describe('placing compositions', () => {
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
});

describe('retiming a reusable block', () => {
	it('extends a rest block hold while retaining entrance, exit, sound length and other uses, with one undo', () => {
		commandHistory.clearHistory();
		sequenceStore.reset();
		timelineStore.__resetForTesting();
		const tracks = layeredTestTracks();
		const items: TimelineItem[] = [
			{
				id: 'title',
				type: 'text',
				label: 'Title',
				trackId: tracks[0]!.id,
				from: 0,
				durationInFrames: 300,
				keyframes: {
					opacity: { frames: [0, 15, 285, 299], values: [0, 1, 1, 0] }
				}
			},
			{
				id: 'timer',
				type: 'text',
				label: 'Timer',
				trackId: tracks[1]!.id,
				from: 0,
				durationInFrames: 300,
				timer: { style: 'ring', direction: 'down', format: 'clock' }
			},
			{
				id: 'chime',
				type: 'audio',
				label: 'Chime',
				trackId: tracks[2]!.id,
				from: 285,
				durationInFrames: 15,
				mediaId: 'sound'
			}
		];
		sequenceStore.load(
			{
				...createEmptyTimeline(),
				tracks,
				compositions: [
					{
						id: 'block',
						name: 'Rest',
						fps: 30,
						width: 1920,
						height: 1080,
						durationInFrames: 300,
						tracks,
						items,
						transitions: [],
						reusableHold: reusableBlockHold(items, 300)
					}
				]
			},
			{ width: 1920, height: 1080, fps: 30 }
		);
		const first = nestSequence('block', 0);
		const second = nestSequence('block', 900);
		expect(resizeReusableBlock(first[0]!, 20)).toBe(true);
		const resized = sequenceStore.compositionById.get(
			timelineStore.itemById.get(first[0]!)!.compositionId!
		)!;
		expect(resized.items[0]!.keyframes?.opacity?.frames).toEqual([0, 15, 585, 599]);
		expect(resized.items[1]!.durationInFrames).toBe(600);
		expect(resized.items[2]).toMatchObject({ from: 585, durationInFrames: 15 });
		expect(first.map((id) => timelineStore.itemById.get(id)?.durationInFrames)).toEqual([600, 600]);
		expect(timelineStore.itemById.get(second[0]!)?.compositionId).toBe('block');
		commandHistory.undo();
		expect(first.map((id) => timelineStore.itemById.get(id)?.durationInFrames)).toEqual([300, 300]);
	});
	it('does not mistake a long animated entrance for a reusable hold', () => {
		const item: TimelineItem = {
			id: 'title',
			type: 'text',
			label: 'Title',
			trackId: 'track',
			from: 0,
			durationInFrames: 300,
			keyframes: { opacity: { frames: [0, 285, 299], values: [0, 1, 0] } }
		};
		expect(reusableBlockHold([item], 300)).toBeUndefined();
	});
});
