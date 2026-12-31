/* oxlint-disable anti-slop/no-chained-type-assertions, anti-slop/require-safety-comment-for-type-assertion, anti-slop/no-known-value-widening */
import { describe, expect, it } from 'vitest';
import type {
	SubComposition,
	TimelineItem,
	TimelineTrack,
	TimelineTransition
} from '../project/types';
import {
	planMixdown,
	planNestedMixdown,
	frameToSourceSeconds,
	sliceMixEntries
} from '../media/render-plan';
import { collectMixEntryDuckWindows, mixEntryDuckGainAtTime } from './audio-ducking';
import {
	audioCrossfadeGainAtFrame,
	equalPowerGain,
	transitionGainSpansForItem
} from './transition-crossfade';

describe('ducking nested audio', () => {
	function track(id: string, order = 0, extra: Partial<TimelineTrack> = {}): TimelineTrack {
		return {
			id,
			name: id,
			height: 64,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			order,
			...extra
		};
	}

	function item(extra: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id: 'item',
			trackId: 'track-a',
			from: 0,
			durationInFrames: 60,
			label: '',
			type: 'audio',
			mediaId: 'media-a',
			...extra
		};
	}

	describe('MixEntry duck window is authored, not transition-extended', () => {
		it('maps duck windows through nesting transforms (source-window clip, speed)', () => {
			const fps = 30;
			const sub: SubComposition = {
				id: 'sub',
				name: 'Sub',
				items: [
					item({
						id: 'leaf',
						trackId: 'sub-a',
						from: 0,
						durationInFrames: 60,
						mediaId: 'media-leaf',
						audioDucking: { duckOthersDb: -9 }
					})
				],
				tracks: [track('sub-a', 0)],
				transitions: [],
				fps,
				width: 1920,
				height: 1080,
				durationInFrames: 60
			};
			const wrapper = item({
				id: 'wrapper',
				type: 'composition',
				compositionId: 'sub',
				trackId: 'root-a',
				from: 0,
				durationInFrames: 30,
				sourceStart: 10,
				sourceEnd: 40,
				mediaId: undefined
			}) as TimelineItem;
			const entries = planNestedMixdown([wrapper], [track('root-a', 0)], fps, [], [sub]);
			expect(entries).toHaveLength(1);
			const e = entries[0]!;
			// Duck window is translated, not clamped, so it can be negative when slice starts mid-window
			expect(e.duckStartSeconds).toBeCloseTo(-10 / fps);
			expect(e.duckEndSeconds).toBeCloseTo(50 / fps);
			expect(e.whenSeconds).toBeCloseTo(0);
			expect(e.durationSeconds).toBeCloseTo(30 / fps);

			// Wrapper speed scales the duck window with the media: leaf duration
			// 30 frames = 1s, wrapper speed 2 halves duration to 0.5s, duck window
			// also halved, so a target is ducked at 0.25s but free at 0.6s.
			const fastSub: SubComposition = {
				...sub,
				items: [
					item({
						id: 'leaf',
						trackId: 'sub-a',
						from: 0,
						durationInFrames: 30,
						mediaId: 'media-leaf',
						audioDucking: { duckOthersDb: -12, attackSec: 0, releaseSec: 0 }
					})
				],
				durationInFrames: 30
			};
			const fastWrapper = item({
				id: 'wrapper',
				type: 'composition',
				compositionId: 'sub',
				trackId: 'root-a',
				from: 0,
				durationInFrames: 15,
				speed: 2,
				sourceStart: 0,
				mediaId: undefined
			}) as TimelineItem;
			const fastEntries = planNestedMixdown(
				[fastWrapper],
				[track('root-a', 0)],
				fps,
				[],
				[fastSub]
			);
			const fastEntry = fastEntries[0]!;
			expect(fastEntry.duckStartSeconds).toBeCloseTo(0);
			expect(fastEntry.duckEndSeconds).toBeCloseTo(0.5);
			expect(fastEntry.durationSeconds).toBeCloseTo(0.5);
			const target = item({
				id: 'target',
				trackId: 'root-b',
				from: 0,
				durationInFrames: 60,
				mediaId: 'media-target'
			});
			const targetEntries = planMixdown(
				[target],
				[track('root-a', 0), track('root-b', 1)],
				fps,
				[]
			);
			const all = [...fastEntries, ...targetEntries];
			const allWindows = collectMixEntryDuckWindows(all);
			const targetEntry = all.find((x) => x.itemId === 'target')!;
			expect(mixEntryDuckGainAtTime(0.25, targetEntry, allWindows)).toBeCloseTo(10 ** (-12 / 20));
			expect(mixEntryDuckGainAtTime(0.6, targetEntry, allWindows)).toBeCloseTo(1);
			const normalized = planMixdown(
				[
					item({ id: 'clamped', audioDucking: { duckOthersDb: -80 } }),
					item({ id: 'default', audioDucking: { duckOthersDb: -9 } }),
					item({
						id: 'ramps',
						audioDucking: { duckOthersDb: -9, attackSec: 0.5, releaseSec: 0.4 }
					})
				],
				[track('track-a')],
				fps
			);
			expect(collectMixEntryDuckWindows(normalized)[1]).toMatchObject({
				attackSeconds: 0.08,
				releaseSeconds: 0.25
			});
			expect(normalized.map((entry) => entry.ducking)).toEqual([
				{ duckOthersDb: -60 },
				{ duckOthersDb: -9 },
				{ duckOthersDb: -9, attackSec: 0.5, releaseSec: 0.4 }
			]);
		});
	});
});

describe('exported audio', () => {
	function track(id: string, order: number, extra: Partial<TimelineTrack> = {}): TimelineTrack {
		return {
			id,
			name: id,
			kind: 'audio',
			height: 64,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			order,
			...extra
		};
	}
	function item(extra: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id: 'c',
			trackId: 't',
			from: 0,
			durationInFrames: 100,
			label: '',
			type: 'audio',
			mediaId: 'm',
			...extra
		};
	}

	describe('export audio final - trim, gain, speed', () => {
		it('keeps exact trim boundaries sample-accurate', () => {
			const fps = 30;
			const clip = item({
				from: 10,
				durationInFrames: 60,
				sourceStart: 30,
				sourceFps: 30,
				sourceEnd: 90
			});
			expect(frameToSourceSeconds(clip, 10, fps)).toBeCloseTo(1);
			expect(frameToSourceSeconds(clip, 70, fps)).toBeCloseTo(3);
			const entries = planMixdown([clip], [track('t', 0)], fps);
			expect(entries[0]?.sourceOffsetSeconds).toBeCloseTo(1);
			expect(entries[0]?.durationSeconds).toBeCloseTo(2);
			const sliced = sliceMixEntries(entries, 1, 2);
			expect(sliced[0]?.whenSeconds).toBe(0);
			expect(sliced[0]?.durationSeconds).toBeCloseTo(1);
			// Sliced at 1 sec: original starts at 0.333, so skipped 0.666 translates to source offset 1.666
			expect(sliced[0]?.sourceOffsetSeconds).toBeCloseTo(1.666, 2);

			const longClip = planMixdown(
				[item({ from: 0, durationInFrames: 3000 })],
				[track('t', 0)],
				fps
			);
			const withGainPoints = [
				{
					...longClip[0]!,
					gainPoints: [
						{ whenSeconds: 0, value: 1 },
						{ whenSeconds: 97, value: 1 },
						{ whenSeconds: 100, value: 0 }
					]
				}
			];
			const tailSlice = sliceMixEntries(withGainPoints, 96, 100);
			expect(tailSlice).toHaveLength(1);
			expect(tailSlice[0]?.whenSeconds).toBe(0);
			expect(tailSlice[0]?.sourceOffsetSeconds).toBe(96);
			expect(tailSlice[0]?.durationSeconds).toBe(4);
			expect(tailSlice[0]?.gainPoints).toEqual([
				{ whenSeconds: 0, value: 1 },
				{ whenSeconds: 1, value: 1 },
				{ whenSeconds: 4, value: 0 }
			]);
		});

		it('respects mute, solo, gain, fades and speed', () => {
			const muted = planMixdown([item({ mediaId: 'a' })], [track('t', 0, { muted: true })], 30);
			expect(muted).toEqual([]);
			const soloTracks = [track('t', 0), track('s', 1, { solo: true })];
			const soloEntries = planMixdown(
				[item({ trackId: 't', mediaId: 'a' }), item({ trackId: 's', mediaId: 'b' })],
				soloTracks,
				30
			);
			expect(soloEntries.map((e) => e.mediaId)).toEqual(['b']);
			const gain = planMixdown(
				[item({ mediaId: 'a', volume: 0.5 })],
				[track('t', 0, { volume: 0.5 })],
				30
			);
			expect(gain[0]?.gainPoints[0]?.value).toBeCloseTo(0.25);
			const faded = planMixdown(
				[item({ durationInFrames: 60, audioFadeIn: 0.5, audioFadeOut: 0.5 })],
				[track('t', 0)],
				30
			)[0]!;
			expect(faded.gainPoints[0]).toMatchObject({ whenSeconds: 0, value: 0 });
			// The mixer draws straight lines between points, so the flat middle needs none of its own.
			const middle = faded.gainPoints.findIndex((point) => point.whenSeconds > 1);
			expect(faded.gainPoints[middle - 1]?.value).toBe(1);
			expect(faded.gainPoints[middle]?.value).toBe(1);
			expect(faded.gainPoints.at(-1)).toMatchObject({ whenSeconds: 2, value: 0 });

			const fast = planMixdown(
				[item({ mediaId: 'a', speed: 2, durationInFrames: 60 })],
				[track('t', 0)],
				30
			);
			expect(fast[0]?.playbackRate).toBe(2);
			expect(fast[0]?.durationSeconds).toBeCloseTo(2);
		});
	});
});

describe('crossfading', () => {
	const FPS = 30;

	function track(id: string, kind: 'video' | 'audio' = 'video', volume = 1): TimelineTrack {
		return {
			id,
			name: id,
			kind,
			height: 64,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			order: kind === 'video' ? 0 : 1,
			volume
		};
	}

	function clip(extra: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id: 'clip',
			trackId: 'video',
			from: 0,
			durationInFrames: 60,
			label: '',
			type: 'video',
			mediaId: 'media-1',
			sourceStart: 0,
			sourceEnd: 60,
			sourceDuration: 90,
			sourceFps: FPS,
			...extra
		};
	}

	function transition(
		fromItemId: string,
		toItemId: string,
		durationInFrames = 20,
		extra: Partial<TimelineTransition> = {}
	): TimelineTransition {
		return {
			id: `transition-${fromItemId}-${toItemId}`,
			type: 'crossfade',
			durationInFrames,
			fromItemId,
			toItemId,
			...extra
		};
	}

	describe('equal-power transition gain', () => {
		it('hits exact endpoints and keeps summed power constant', () => {
			for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
				const outgoing = equalPowerGain(progress, false);
				const incoming = equalPowerGain(progress, true);
				expect(outgoing * outgoing + incoming * incoming).toBeCloseTo(1, 12);
			}
			expect(equalPowerGain(0, false)).toBe(1);
			expect(equalPowerGain(0, true)).toBe(0);
			expect(equalPowerGain(1, false)).toBeCloseTo(0, 12);
			expect(equalPowerGain(1, true)).toBe(1);
		});
	});

	describe('preview crossfade', () => {
		it('deduplicates matching video and linked-audio transitions', () => {
			const leftVideo = clip({ id: 'left-video', linkedGroupId: 'left-group' });
			const rightVideo = clip({
				id: 'right-video',
				from: 60,
				mediaId: 'media-2',
				linkedGroupId: 'right-group'
			});
			const leftAudio = clip({
				id: 'left-audio',
				type: 'audio',
				trackId: 'audio',
				linkedGroupId: 'left-group'
			});
			const rightAudio = clip({
				id: 'right-audio',
				type: 'audio',
				trackId: 'audio',
				from: 60,
				mediaId: 'media-2',
				linkedGroupId: 'right-group',
				sourceStart: 10,
				sourceEnd: 70
			});
			const transitions = [
				transition('left-video', 'right-video'),
				transition('left-audio', 'right-audio')
			];
			const items = [leftVideo, rightVideo, leftAudio, rightAudio];
			const itemsById = new Map(items.map((item) => [item.id, item]));
			expect(transitionGainSpansForItem(rightAudio, transitions, itemsById, FPS)).toHaveLength(1);
			expect(audioCrossfadeGainAtFrame(rightAudio, 60, transitions, itemsById)).toBeCloseTo(
				Math.sin((10 / 19) * (Math.PI / 2)),
				12
			);
		});
	});

	describe('transition mix planning', () => {
		it.each<Partial<TimelineItem>>([
			{ sourceStart: 30, sourceEnd: 90 },
			{ speed: 2 },
			{ isReversed: true },
			{ sourceFps: 24 },
			{ speedRamp: [{ id: 'ramp', sourceFrame: 0, speed: 2, easing: 'linear' }] }
		])('keeps independently sourced linked audio audible: %j', (source) => {
			const video = clip({ id: 'video', linkedGroupId: 'edit-group' });
			const audio = clip({
				id: 'audio',
				type: 'audio',
				trackId: 'audio',
				linkedGroupId: 'edit-group',
				...source
			});
			expect(
				planMixdown([video, audio], [track('video'), track('audio', 'audio')], FPS).map(
					(entry) => entry.itemId
				)
			).toEqual(['video', 'audio']);
		});
	});
});
