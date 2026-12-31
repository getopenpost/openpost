import { describe, expect, it } from 'vitest';
import { timelineOffsetToSourceFrame, playbackRateCurve } from './source-time-map';
import { audioClipFadeGainAtFrame } from '../media/clip-fades';
import type { TimelineItem, TimelineTrack, TimelineTransition } from '../project/types';
import {
	isRateStretchableType,
	planRateStretchGesture,
	planTrimGesture,
	planLinkedMoveGesture
} from './edit-gesture';
import { clampEditDeltaToPreserveState } from './edit-constraints';

describe('trimming and stretching', () => {
	function video(
		id: string,
		trackId: string,
		from: number,
		durationInFrames: number,
		extra: Partial<TimelineItem> = {}
	): TimelineItem {
		return {
			id,
			trackId,
			from,
			durationInFrames,
			label: id,
			type: 'video',
			...extra
		};
	}

	describe('rate-stretch gesture parity', () => {
		it('treats video, audio, composition, and looping GIFs as stretchable only', () => {
			expect(isRateStretchableType(video('v', 't', 0, 10))).toBe(true);
			expect(isRateStretchableType({ ...video('a', 't', 0, 10), type: 'audio' })).toBe(true);
			expect(isRateStretchableType({ ...video('c', 't', 0, 10), type: 'composition' })).toBe(true);
			expect(
				isRateStretchableType({
					...video('g', 't', 0, 10),
					type: 'image',
					label: 'loop.gif'
				})
			).toBe(true);
			expect(
				isRateStretchableType({
					...video('s', 't', 0, 10),
					type: 'image',
					label: 'still.png'
				})
			).toBe(false);
			expect(isRateStretchableType({ ...video('x', 't', 0, 10), type: 'text' })).toBe(false);
		});

		it('changes only speed for looping GIFs, keeping duration fixed', () => {
			const item = video('gif', 't', 0, 100, {
				type: 'image',
				label: 'loop.gif',
				speed: 1
			});
			const plan = planRateStretchGesture(item, 'end', 30, [item], 30, [], 1);
			expect(plan?.patch.speed).toBe(0.9);
			expect('durationInFrames' in (plan?.patch ?? {})).toBe(false);
		});
	});

	it('preserves the existing fade envelope when dragging a trimmed clip edge', () => {
		const item = video('clip', 't', 15, 285, {
			sourceStart: 15,
			sourceEnd: 300,
			sourceFps: 30,
			audioFadeIn: 2,
			audioFadeOut: 2,
			audioFadeOffsets: { in: 0.5, out: 0 }
		});
		const plan = planTrimGesture(item, 'start', 15, [item], 30, [], 0);
		const trimmed = { ...item, ...plan.patch };
		expect(trimmed.from).toBe(30);
		expect(audioClipFadeGainAtFrame(trimmed, 30, 30)).toBeCloseTo(0.5);
		expect(audioClipFadeGainAtFrame(trimmed, 270, 30)).toBeCloseTo(0.5);
	});

	describe('trimmed source playback', () => {
		it('keeps a linear source speed ramp after trimming inside the ramp', () => {
			const original = video('v', 't', 0, 83, {
				sourceStart: 0,
				sourceEnd: 120,
				sourceDuration: 120,
				sourceFps: 30,
				speed: 1,
				speedRamp: [
					{ id: 'a', sourceFrame: 0, speed: 1, easing: 'linear' },
					{ id: 'b', sourceFrame: 120, speed: 2, easing: 'linear' }
				]
			});
			const plan = planTrimGesture(original, 'start', 40, [original], 30, [], 0);
			const retained = { ...original, ...plan.patch };
			expect(retained.sourceStart).toBe(47);
			// Integrating 1 / (1 + source / 120) gives elapsed = 120 * ln(1 + source / 120).
			expect(timelineOffsetToSourceFrame(retained, 20, 30)).toBeCloseTo(
				167 * Math.exp(20 / 120) - 120,
				4
			);
			const curve = playbackRateCurve(retained, 30);
			expect(curve[0]?.offsetFrames).toBe(0);
			expect(curve[0]?.rate).toBeCloseTo(1 + 47 / 120, 5);
			expect(curve.every((point) => point.offsetFrames >= 0)).toBe(true);
		});
	});

	it('keeps implicit ramp endpoints anchored to their original window after trimming', () => {
		const original = video('v', 't', 0, 83, {
			sourceStart: 0,
			sourceEnd: 120,
			sourceDuration: 120,
			sourceFps: 30,
			speed: 1,
			speedRamp: [{ id: 'peak', sourceFrame: 60, speed: 2, easing: 'linear' }]
		});
		const retained = {
			...original,
			...planTrimGesture(original, 'start', 20, [original], 30, [], 0).patch
		};
		expect(retained.sourceStart).toBe(24);
		expect(timelineOffsetToSourceFrame(retained, 10, 30)).toBeCloseTo(
			84 * Math.exp(10 / 60) - 60,
			4
		);
	});

	it('keeps at least one source frame when start-trimming slow or lower-fps clips to one frame', () => {
		const slowClip = video('slow', 't', 0, 20, {
			sourceStart: 10,
			sourceEnd: 20,
			sourceDuration: 100,
			sourceFps: 30,
			speed: 0.5
		});
		const slowTrimmed = {
			...slowClip,
			...planTrimGesture(slowClip, 'start', 19, [slowClip], 30, [], 0).patch
		};
		expect(slowTrimmed.durationInFrames).toBe(1);
		expect(slowTrimmed.sourceStart).toBe(19);
		expect(slowTrimmed.sourceStart).toBeLessThan(slowTrimmed.sourceEnd!);

		const lowerFpsClip = video('low-fps', 't', 0, 5, {
			sourceStart: 10,
			sourceEnd: 12,
			sourceDuration: 100,
			sourceFps: 24,
			speed: 1
		});
		const lowerFpsTrimmed = {
			...lowerFpsClip,
			...planTrimGesture(lowerFpsClip, 'start', 4, [lowerFpsClip], 60, [], 0).patch
		};
		expect(lowerFpsTrimmed.durationInFrames).toBe(1);
		expect(lowerFpsTrimmed.sourceStart).toBe(11);
		expect(lowerFpsTrimmed.sourceStart).toBeLessThan(lowerFpsTrimmed.sourceEnd!);
	});
});

describe('moving clips', () => {
	const tracks: TimelineTrack[] = [
		{
			id: 'upper',
			name: 'Visual 2',
			kind: 'video',
			order: 0,
			height: 64,
			locked: false,
			visible: true,
			muted: false,
			solo: false
		},
		{
			id: 'lower',
			name: 'Visual 1',
			kind: 'video',
			order: 1,
			height: 96,
			locked: false,
			visible: true,
			muted: false,
			solo: false
		},
		{
			id: 'audio',
			name: 'Audio',
			kind: 'audio',
			order: 2,
			height: 72,
			locked: false,
			visible: true,
			muted: false,
			solo: false
		}
	];

	function clip(id: string, type: TimelineItem['type'], trackId = 'upper'): TimelineItem {
		return { id, type, trackId, from: 0, durationInFrames: 30, label: id };
	}

	describe('visual track moves', () => {
		it.each([
			'background',
			'text',
			'image',
			'video',
			'shape',
			'lottie',
			'composition',
			'subtitle',
			'adjustment',
			'controller'
		] as const)('moves %s on the same visual tracks', (type) => {
			const item = clip('item', type);
			expect(
				planLinkedMoveGesture(item, 20, [item], [item.id], {
					trackId: 'lower',
					tracks
				})
			).toEqual([{ id: 'item', from: 20, trackId: 'lower' }]);
		});
		it('rejects audio, locked and occupied destinations', () => {
			const item = clip('item', 'background');
			const original = [{ id: item.id, from: 0, trackId: 'upper' }];
			expect(
				planLinkedMoveGesture(item, 0, [item], [item.id], {
					trackId: 'audio',
					tracks
				})
			).toEqual(original);
			expect(
				planLinkedMoveGesture(item, 0, [item], [item.id], {
					trackId: 'lower',
					tracks: tracks.map((track) => ({
						...track,
						locked: track.id === 'lower'
					}))
				})
			).toEqual(original);
			expect(
				planLinkedMoveGesture(item, 0, [item, clip('occupied', 'video', 'lower')], [item.id], {
					trackId: 'lower',
					tracks
				})
			).toEqual(original);
		});
		it('moves linked audio in time while keeping it on its audio track', () => {
			const item = { ...clip('video', 'video'), linkedGroupId: 'pair' };
			const audio = { ...clip('audio', 'audio', 'audio'), linkedGroupId: 'pair' };
			expect(
				planLinkedMoveGesture(item, 20, [item, audio], [item.id], {
					trackId: 'lower',
					tracks
				})
			).toEqual([
				{ id: 'video', from: 20, trackId: 'lower' },
				{ id: 'audio', from: 20, trackId: 'audio' }
			]);
		});
	});
});

describe('transition and keyframe constraints', () => {
	function item(overrides: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id: 'left',
			trackId: 'video',
			from: 0,
			durationInFrames: 60,
			label: 'Clip',
			type: 'video',
			sourceStart: 30,
			sourceEnd: 90,
			sourceDuration: 120,
			sourceFps: 30,
			...overrides
		};
	}

	const transition: TimelineTransition = {
		id: 'transition',
		type: 'crossfade',
		durationInFrames: 12,
		fromItemId: 'left',
		toItemId: 'right'
	};

	describe('timeline edit constraints', () => {
		it('blocks a one-sided trim that would detach a transition from its cut', () => {
			const left = item();
			const right = item({ id: 'right', from: 60 });
			expect(
				clampEditDeltaToPreserveState({
					requestedDelta: -10,
					items: [left, right],
					transitions: [transition],
					affectedIds: new Set([left.id]),
					buildUpdates: (delta) => [
						{
							id: left.id,
							patch: { durationInFrames: left.durationInFrames + delta }
						}
					]
				})
			).toBe(0);
		});

		it('stops a trim before a kept keyframe enters the transition region', () => {
			const left = item({
				keyframes: { opacity: { frames: [40], values: [1] } }
			});
			const right = item({ id: 'right', from: 60 });
			expect(
				clampEditDeltaToPreserveState({
					requestedDelta: -20,
					items: [left, right],
					transitions: [transition],
					affectedIds: new Set([left.id]),
					buildUpdates: (delta) => [
						{
							id: left.id,
							patch: { durationInFrames: left.durationInFrames + delta }
						},
						{ id: right.id, patch: { from: right.from + delta } }
					]
				})
			).toBe(-13);
		});
	});
});
