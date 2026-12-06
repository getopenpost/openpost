import { describe, expect, it } from 'vitest';
import type { TimelineItem } from '../project/types';
import {
	canJoinItems,
	canJoinMultipleItems,
	joinableItemNeighbors,
	joinedTimelineItem
} from './join-items';
import {
	getLinkedSyncOffsetFrames,
	getSynchronizedLinkedCounterpartPair,
	getSynchronizedLinkedItems
} from './utils/linked-items';

describe('joining split clips', () => {
	function clip(overrides: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id: 'left',
			originId: 'source-edit',
			trackId: 'video',
			from: 0,
			durationInFrames: 30,
			label: 'Clip',
			type: 'video',
			mediaId: 'media',
			sourceStart: 0,
			sourceEnd: 30,
			sourceFps: 30,
			...overrides
		};
	}

	describe('join item planning', () => {
		it('accepts a continuous split chain and restores its full source window', () => {
			const left = clip();
			const middle = clip({ id: 'middle', from: 30, sourceStart: 30, sourceEnd: 60 });
			const right = clip({ id: 'right', from: 60, sourceStart: 60, sourceEnd: 90 });
			expect(canJoinMultipleItems([right, left, middle])).toBe(true);
			expect(joinedTimelineItem([right, left, middle])).toMatchObject({
				id: 'left',
				from: 0,
				durationInFrames: 90,
				sourceStart: 0,
				sourceEnd: 90
			});
		});

		it('restores descending source bounds for reversed split siblings', () => {
			const left = clip({ sourceStart: 60, sourceEnd: 90, isReversed: true });
			const right = clip({
				id: 'right',
				from: 30,
				sourceStart: 30,
				sourceEnd: 60,
				isReversed: true
			});
			expect(canJoinItems(left, right)).toBe(true);
			expect(joinedTimelineItem([left, right])).toMatchObject({
				sourceStart: 30,
				sourceEnd: 90,
				isReversed: true
			});
		});

		it('resolves the continuous split siblings on either side of one clip', () => {
			const left = clip();
			const middle = clip({ id: 'middle', from: 30, sourceStart: 30, sourceEnd: 60 });
			const right = clip({ id: 'right', from: 60, sourceStart: 60, sourceEnd: 90 });
			const unrelated = clip({
				id: 'unrelated',
				originId: 'other',
				from: 60,
				sourceStart: 60,
				sourceEnd: 90
			});

			expect(joinableItemNeighbors([unrelated, right, left, middle], middle)).toEqual({
				previous: left,
				next: right
			});
			expect(joinableItemNeighbors([middle, unrelated], middle)).toEqual({});
		});

		it('rejects gaps, different speeds, directions, sources, tracks, and lineages', () => {
			const left = clip();
			const baseRight = clip({ id: 'right', from: 30, sourceStart: 30, sourceEnd: 60 });
			expect(canJoinItems(left, { ...baseRight, from: 31 })).toBe(false);
			expect(canJoinItems(left, { ...baseRight, speed: 2 })).toBe(false);
			expect(canJoinItems(left, { ...baseRight, isReversed: true })).toBe(false);
			expect(canJoinItems(left, { ...baseRight, mediaId: 'other' })).toBe(false);
			expect(canJoinItems(left, { ...baseRight, trackId: 'other' })).toBe(false);
			expect(canJoinItems(left, { ...baseRight, originId: 'other' })).toBe(false);
			expect(joinedTimelineItem([left, { ...baseRight, audioDetached: true }])).toBeNull();
			expect(joinedTimelineItem([{ ...left, audioDetached: true }, baseRight])).toBeNull();
		});
	});
});

describe('matching linked clips', () => {
	function mediaItem(overrides: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id: 'video',
			trackId: 'video-track',
			from: 0,
			durationInFrames: 60,
			label: 'Clip',
			type: 'video',
			mediaId: 'media',
			linkedGroupId: 'group',
			sourceStart: 0,
			sourceEnd: 60,
			speed: 1,
			...overrides
		};
	}

	describe('synchronized linked items', () => {
		it('keeps a frame-aligned audio companion in the edit group', () => {
			const video = mediaItem();
			const audio = mediaItem({
				id: 'audio',
				trackId: 'audio-track',
				type: 'audio'
			});
			expect(getSynchronizedLinkedItems([video, audio], video.id).map((item) => item.id)).toEqual([
				'video',
				'audio'
			]);
		});

		it('matches both sides of a cut on the companion track', () => {
			const leftVideo = mediaItem({ id: 'left-video', linkedGroupId: 'left' });
			const leftAudio = mediaItem({
				id: 'left-audio',
				trackId: 'audio-track',
				type: 'audio',
				linkedGroupId: 'left'
			});
			const rightVideo = mediaItem({
				id: 'right-video',
				from: 60,
				sourceStart: 60,
				sourceEnd: 120,
				linkedGroupId: 'right'
			});
			const rightAudio = mediaItem({
				id: 'right-audio',
				trackId: 'audio-track',
				type: 'audio',
				from: 60,
				sourceStart: 60,
				sourceEnd: 120,
				linkedGroupId: 'right'
			});

			expect(
				getSynchronizedLinkedCounterpartPair(
					[leftVideo, leftAudio, rightVideo, rightAudio],
					leftVideo.id,
					rightVideo.id
				)
			).toEqual({ leftCounterpart: leftAudio, rightCounterpart: rightAudio });
		});
	});

	describe('linked A/V sync offset', () => {
		it('reports opposing offsets after either linked clip moves alone', () => {
			const video = mediaItem({ from: 12 });
			const audio = mediaItem({
				id: 'audio',
				trackId: 'audio-track',
				type: 'audio'
			});
			expect(getLinkedSyncOffsetFrames([video, audio], video.id, 30)).toBe(12);
			expect(getLinkedSyncOffsetFrames([video, audio], audio.id, 30)).toBe(-12);
		});

		it('chooses the closest valid companion in a larger linked group', () => {
			const video = mediaItem({ from: 20 });
			const closeAudio = mediaItem({
				id: 'audio-close',
				trackId: 'audio-track',
				type: 'audio',
				from: 16
			});
			const farAudio = mediaItem({
				id: 'audio-far',
				trackId: 'audio-track-2',
				type: 'audio',
				from: 0
			});
			expect(getLinkedSyncOffsetFrames([video, farAudio, closeAudio], video.id, 30)).toBe(4);
		});
	});
});
