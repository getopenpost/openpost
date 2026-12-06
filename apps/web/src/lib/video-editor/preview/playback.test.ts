import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { Clock, type ClockTimeSource } from './clock';
import { resolveAudioOwner, resolveReverseShuttleAudioUrl } from './audio-owner';
import type { MediaPoolEntry } from '../media/pool.svelte';
import type { TimelineItem, TimelineTrack, TimelineTransition } from '../project/types';
import {
	findTransitionHold,
	synchronizePausedTransitionMedia,
	TRANSITION_HOLD_SEEK_EPSILON_SECONDS
} from './transition-prearm';

describe('the preview clock', () => {
	class FakeTimeSource implements ClockTimeSource {
		seconds = 0;
		now(): number {
			return this.seconds;
		}
		advance(seconds: number): void {
			this.seconds += seconds;
		}
	}

	interface RafHarness {
		flush: (count?: number) => void;
		readonly pending: number;
	}

	function rafHarness(): RafHarness {
		const callbacks: FrameRequestCallback[] = [];
		vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
			callbacks.push(callback);
			return callbacks.length;
		});
		vi.stubGlobal('cancelAnimationFrame', () => {});
		return {
			get pending() {
				return callbacks.length;
			},
			flush(count = 1) {
				for (let i = 0; i < count; i++) {
					callbacks.shift()?.(performance.now());
				}
			}
		};
	}

	describe('Clock', () => {
		let time: FakeTimeSource;
		let raf: ReturnType<typeof rafHarness>;

		beforeEach(() => {
			time = new FakeTimeSource();
			raf = rafHarness();
		});
		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it('advances frames at fps × rate while playing', () => {
			const clock = new Clock({ fps: 30, timeSource: time });
			const frames: number[] = [];
			clock.on('framechange', (f) => frames.push(f));

			clock.play();
			time.advance(1); // one second
			raf.flush(2);
			expect(clock.currentFrame).toBe(30);

			clock.setRate(2);
			time.advance(0.5); // half second at 2x
			raf.flush(2);
			expect(clock.currentFrame).toBe(60);

			clock.dispose();
		});

		it('publishes each frame once when its listener pauses playback', () => {
			const clock = new Clock({ fps: 30, timeSource: time });
			const frames: number[] = [];
			clock.on('framechange', (frame) => {
				frames.push(frame);
				if (frame === 5) clock.pause();
			});
			try {
				clock.play();
				time.advance(5 / 30);
				raf.flush();
				expect(frames).toEqual([0, 5]);
				expect(clock.isPlaying).toBe(false);
			} finally {
				clock.dispose();
			}
		});

		it('applies successive J/L rates and direction changes to the clock', async () => {
			const clock = new Clock({ fps: 30, timeSource: time });
			clock.setRate(2);
			expect(clock.playbackRate).toBe(2);
			clock.setRate(-1);
			expect(clock.playbackRate).toBe(-1);
			clock.dispose();
		});
	});
});

describe('audio playback ownership', () => {
	function makeMediaEntry(
		overrides: Partial<MediaPoolEntry['media']> & {
			status?: MediaPoolEntry['status'];
		} = {}
	): MediaPoolEntry {
		const { status = 'ready', ...mediaOverrides } = overrides;
		return {
			media: {
				id: 'm1',
				fileName: 'clip.mp4',
				fileSize: 1000,
				mimeType: 'video/mp4',
				duration: 10,
				width: 1920,
				height: 1080,
				fps: 30,
				codec: 'avc',
				bitrate: 5000,
				audioCodec: 'aac',
				audioCodecSupported: true,
				storageType: 'workspace',
				tags: [],
				...mediaOverrides
			},
			status,
			progress: 1
		};
	}

	function makeItem(overrides: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id: 'item1',
			trackId: 'track1',
			from: 0,
			durationInFrames: 300,
			label: 'item',
			type: 'video',
			mediaId: 'm1',
			...overrides
		};
	}

	function makeTrack(overrides: Partial<TimelineTrack> = {}): TimelineTrack {
		return {
			id: 'track1',
			name: 'Track 1',
			height: 60,
			locked: false,
			visible: true,
			muted: false,
			solo: false,
			order: 0,
			kind: 'video',
			...overrides
		};
	}

	describe('resolveAudioOwner', () => {
		it('returns linkedCompanion when hasLinkedAudioCompanion', () => {
			const entry = makeMediaEntry();
			const videoItem = makeItem({
				id: 'v1',
				type: 'video',
				linkedGroupId: 'g1'
			});
			const audioCompanion = makeItem({
				id: 'a1',
				type: 'audio',
				linkedGroupId: 'g1',
				trackId: 'track2'
			});
			// linkedCompanion detection requires finding a companion item with same linkedGroupId
			expect(
				resolveAudioOwner({
					item: videoItem,
					tracks: [makeTrack()],
					allItems: [videoItem, audioCompanion],
					mediaEntry: entry,
					usesSeparateProxyAudio: false,
					usesProcessedAudio: false
				})
			).toBe('linkedCompanion');
		});

		it('returns embedded for video with audio codec and no overrides', () => {
			const entry = makeMediaEntry({ audioCodec: 'aac' });
			expect(
				resolveAudioOwner({
					item: makeItem({ type: 'video' }),
					tracks: [makeTrack()],
					allItems: [],
					mediaEntry: entry,
					usesSeparateProxyAudio: false,
					usesProcessedAudio: false
				})
			).toBe('embedded');
		});
	});

	describe('resolveReverseShuttleAudioUrl', () => {
		it('uses the audio-bearing source when the visual preview is a video-only proxy', () => {
			expect(
				resolveReverseShuttleAudioUrl(
					makeItem({ type: 'video' }),
					'blob:video-only-proxy',
					'blob:original-with-audio'
				)
			).toBe('blob:original-with-audio');
		});
	});
});

describe('transition playback', () => {
	function videoItem(overrides: Partial<TimelineItem> = {}): TimelineItem {
		return {
			id: 'v1',
			trackId: 'track-1',
			from: 0,
			durationInFrames: 60,
			label: 'Clip',
			type: 'video',
			sourceStart: 0,
			sourceEnd: 120,
			sourceDuration: 120,
			sourceFps: 30,
			speed: 1,
			...overrides
		};
	}

	function transition(overrides: Partial<TimelineTransition> = {}): TimelineTransition {
		return {
			id: 't1',
			type: 'crossfade',
			durationInFrames: 20,
			alignment: 0.5,
			fromItemId: 'v1',
			toItemId: 'v2',
			...overrides
		};
	}

	function fakeVideo(currentTime = 0, paused = true): HTMLVideoElement {
		const dataset: Record<string, string> = {};
		const stub = {
			currentTime,
			paused,
			readyState: 1,
			playbackRate: 1,
			dataset,
			pause() {
				stub.paused = true;
			}
		};
		// SAFETY: synchronizePausedTransitionMedia only touches currentTime,
		// paused, readyState, playbackRate, dataset, and pause(), all present above.
		return stub as HTMLVideoElement;
	}

	describe('findTransitionHold', () => {
		const from = videoItem({ id: 'v1', from: 0, durationInFrames: 60 });
		const to = videoItem({ id: 'v2', from: 60, durationInFrames: 60 });
		const itemById = new Map([
			['v1', from],
			['v2', to]
		]);
		// 20-frame window centered on cut 60 → [50, 70).
		const transitions = [transition()];

		it('holds both participants inside the window with progress 0..1', () => {
			const outgoing = findTransitionHold({
				itemId: 'v1',
				frame: 50,
				transitions,
				itemById
			});
			expect(outgoing).toMatchObject({
				transitionId: 't1',
				outgoing: true,
				progress: 0
			});
			const incoming = findTransitionHold({
				itemId: 'v2',
				frame: 69,
				transitions,
				itemById
			});
			expect(incoming).toMatchObject({ transitionId: 't1', outgoing: false });
			expect(incoming?.progress).toBeGreaterThan(0.9);
		});
	});

	describe('synchronizePausedTransitionMedia', () => {
		it('seeks only outside the 0.001s epsilon and flags the lane', () => {
			expect(TRANSITION_HOLD_SEEK_EPSILON_SECONDS).toBe(0.001);
			const held = fakeVideo(2.0);
			const settled = synchronizePausedTransitionMedia(held, 2.0005);
			expect(settled).toEqual({ held: true, seekIssued: false });
			expect(held.dataset.transitionHold).toBe('1');
			expect(held.dataset.transitionSourceRamp).toBe('1');

			const cold = fakeVideo(1.0, false);
			const moved = synchronizePausedTransitionMedia(cold, 2.0);
			expect(moved).toEqual({ held: false, seekIssued: true });
			expect(cold.currentTime).toBe(2.0);
			expect(cold.paused).toBe(true);
		});
	});
});
