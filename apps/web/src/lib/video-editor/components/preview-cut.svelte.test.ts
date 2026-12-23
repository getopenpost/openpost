import { expect, it } from 'vitest';
import { tick } from 'svelte';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import PreviewPlayer from './preview-player.svelte';
import { editorSession } from '../editor.svelte';
import { createBlankProject } from '../project/defaults';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { mediaPool } from '../media/pool.svelte';
import { peekSharedPreviewAudioContext } from '../audio/preview-audio-graph';
import {
	activeMixerTrackIds,
	readMixerMasterLevels,
	readMixerTrackLevels
} from '../audio/audio-mixer';
import { previewPlaybackSettings } from '../preview/playback-settings.svelte';
import { clearPreviewDecoderPrewarm, prewarmPreviewFrame } from '../preview/decoder-prewarm-client';
import fixtureUrl from '../../../../../../tests/app/fixtures/product-screenshots/study-sos-demo.mp4?url';
import '../../../routes/layout.css';

it.for(['auto', 'full'] as const)(
	'keeps video and audio playing across a source cut at %s quality',
	{ timeout: 30000 },
	async (quality, { signal }) => {
		await page.viewport(1000, 650);
		const previousQuality = previewPlaybackSettings.previewQuality;
		const previousVolume = previewPlaybackSettings.volume;
		const previousMuted = previewPlaybackSettings.muted;
		previewPlaybackSettings.setPreviewQuality(quality);
		previewPlaybackSettings.setVolume(1);
		previewPlaybackSettings.setMuted(false);
		const project = createBlankProject('Cut playback');
		project.timeline!.items = [
			{
				id: 'soundtrack',
				type: 'audio',
				label: 'Soundtrack',
				trackId: 'track-audio',
				from: 0,
				durationInFrames: 90,
				mediaId: 'cut-video',
				sourceStart: 0,
				sourceEnd: 90,
				sourceFps: 30
			},
			{
				id: 'before',
				type: 'video',
				label: 'Before',
				trackId: 'track-video-main',
				from: 0,
				durationInFrames: 30,
				mediaId: 'cut-video',
				sourceStart: 0,
				sourceEnd: 30,
				sourceFps: 30
			},
			{
				id: 'after',
				type: 'video',
				label: 'After',
				trackId: 'track-video-main',
				from: 30,
				durationInFrames: 60,
				mediaId: 'cut-video',
				sourceStart: 60,
				sourceEnd: 120,
				sourceFps: 30
			}
		];
		const media = {
			id: 'cut-video',
			storageType: 'cloud' as const,
			remoteUrl: fixtureUrl,
			fileName: 'cut.mp4',
			fileSize: 185000,
			mimeType: 'video/mp4',
			duration: 8,
			width: 640,
			height: 360,
			fps: 30,
			codec: 'avc',
			bitrate: 100000,
			hasAudio: true,
			tags: []
		};
		mediaPool.loadAll([media]);
		editorSession.project = project;
		sequenceStore.load(project.timeline!, project.metadata);
		editorSession.stopPlayback();
		editorSession.clock.setFps(project.metadata.fps);
		await prewarmPreviewFrame(media, 2);
		const screen = await render(PreviewPlayer, { onedit: () => {} });
		screen.container.style.cssText = 'display:flex;width:960px;height:600px';
		const blankFrames: number[] = [];
		const pixels = document.createElement('canvas');
		pixels.width = 64;
		pixels.height = 36;
		const context = pixels.getContext('2d')!;
		let sampling = true;
		let sampled = 0;
		let audioPeak = 0;
		let afterPeak = 0;
		let soundtrackPeak = 0;
		let firstAudioFrame: number | null = null;
		let firstAfterVideo: {
			paused: boolean;
			readyState: number;
			currentTime: number;
			volume: number;
			muted: boolean;
		} | null = null;
		const audioStates = new Set<string>();
		const mixerTracks = new Set<string>();
		const audioDiagnostics = () =>
			`context=${[...audioStates].join('|') || 'unobserved'} mixerTracks=${[...mixerTracks].join('|') || 'none'} firstAudioFrame=${firstAudioFrame ?? 'none'} afterVideo=${JSON.stringify(firstAfterVideo)}`;
		const sample = async () => {
			await tick();
			if (!sampling) return;
			const frame = timelineStore.currentFrame;
			audioStates.add(peekSharedPreviewAudioContext()?.state ?? 'missing');
			if (frame >= 30 && frame < 60) {
				const after = readMixerTrackLevels('video:after');
				afterPeak = Math.max(afterPeak, after.peakLeft, after.peakRight);
				const soundtrack = readMixerTrackLevels('track-audio');
				soundtrackPeak = Math.max(soundtrackPeak, soundtrack.peakLeft, soundtrack.peakRight);
				const levels = readMixerMasterLevels();
				audioPeak = Math.max(audioPeak, levels.peakLeft, levels.peakRight);
				if (levels.peakLeft > 0 || levels.peakRight > 0) firstAudioFrame ??= frame;
				for (const trackId of activeMixerTrackIds()) mixerTracks.add(trackId);
				sampled++;
				const layer = screen.container.querySelector('[data-preview-item="after"]');
				const video = layer?.querySelector('video');
				const fallback = layer?.querySelector<HTMLCanvasElement>('[data-seek-fallback]');
				firstAfterVideo ??= video
					? {
							paused: video.paused,
							readyState: video.readyState,
							currentTime: video.currentTime,
							volume: video.volume,
							muted: video.muted
						}
					: null;
				context.clearRect(0, 0, pixels.width, pixels.height);
				if (
					video &&
					video.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
					video.videoWidth > 0
				)
					try {
						context.drawImage(video, 0, 0, pixels.width, pixels.height);
					} catch (error) {
						if (!(error instanceof DOMException) || error.name !== 'InvalidStateError') throw error;
					}
				if (
					fallback &&
					!fallback.hidden &&
					fallback.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
					fallback.width > 0
				)
					context.drawImage(fallback, 0, 0, pixels.width, pixels.height);
				// This fixture contains a lit screen and face through the cut. Inspect
				// drawable RGB pixels, since a pending seek may still retain a frame.
				const hasPicture = context
					.getImageData(0, 0, pixels.width, pixels.height)
					.data.some((value, index) => index % 4 !== 3 && value > 32);
				if (!hasPicture) blankFrames.push(frame);
			}
			requestAnimationFrame(sample);
		};
		try {
			await expect
				.poll(() => screen.container.querySelector('video')?.readyState)
				.toBeGreaterThanOrEqual(2);
			const audioContext = peekSharedPreviewAudioContext();
			if (!audioContext) throw new Error('Preview audio context was not created.');
			if (audioContext.state === 'running') await audioContext.suspend();
			expect(audioContext.state).toBe('suspended');
			const pasteboard = screen.container.querySelector<HTMLElement>('[data-program-pasteboard]');
			if (!pasteboard) throw new Error('Program pasteboard region was not rendered.');
			await userEvent.click(pasteboard);
			// A cold audio device can still be starting when the click returns. Wait for
			// its transition before startPlayback can issue another resume request.
			if (audioContext.state === 'suspended') {
				await new Promise<void>((resolve, reject) => {
					audioContext.addEventListener('statechange', () => resolve(), { once: true, signal });
					signal.addEventListener('abort', () => reject(signal.reason), { once: true });
				});
			}
			expect(audioContext.state).toBe('running');
			requestAnimationFrame(sample);
			// Play the lead-in so audio can start before the cut. Observe a full second
			// after it rather than depending on a few animation frames under test load.
			editorSession.clock.seek(0);
			editorSession.startPlayback({ start: 0, end: 90 });
			await expect
				.poll(() => timelineStore.currentFrame, { timeout: 8000 })
				.toBeGreaterThanOrEqual(75);
			expect(sampled, audioDiagnostics()).toBeGreaterThan(0);
			expect(audioPeak, audioDiagnostics()).toBeGreaterThan(0);
			expect(afterPeak, audioDiagnostics()).toBeGreaterThan(0);
			expect(soundtrackPeak, audioDiagnostics()).toBeGreaterThan(0);
			expect(blankFrames, audioDiagnostics()).toEqual([]);
		} finally {
			sampling = false;
			editorSession.stopPlayback();
			await screen.unmount();
			clearPreviewDecoderPrewarm();
			mediaPool.clear();
			timelineStore.__resetForTesting();
			sequenceStore.reset();
			editorSession.project = null;
			previewPlaybackSettings.setPreviewQuality(previousQuality);
			previewPlaybackSettings.setVolume(previousVolume);
			previewPlaybackSettings.setMuted(previousMuted);
		}
		expect(activeMixerTrackIds()).not.toContain('track-audio');
	}
);

it(
	'cues paused sound at the playhead and keeps playing while a clip is edited',
	{ timeout: 30000 },
	async () => {
		await page.viewport(1000, 650);
		const project = createBlankProject('Edit during playback');
		const clip = {
			label: 'Clip',
			from: 0,
			durationInFrames: 180,
			mediaId: 'edit-video',
			sourceStart: 0,
			sourceEnd: 180,
			sourceFps: 30
		};
		project.timeline!.items = [
			{ ...clip, id: 'sound', type: 'audio', trackId: 'track-audio' },
			{ ...clip, id: 'picture', type: 'video', trackId: 'track-video-main' }
		];
		mediaPool.loadAll([
			{
				id: 'edit-video',
				storageType: 'cloud',
				remoteUrl: fixtureUrl,
				fileName: 'edit.mp4',
				fileSize: 185000,
				mimeType: 'video/mp4',
				duration: 8,
				width: 640,
				height: 360,
				fps: 30,
				codec: 'avc',
				bitrate: 100000,
				hasAudio: true,
				tags: []
			}
		]);
		editorSession.project = project;
		sequenceStore.load(project.timeline!, project.metadata);
		editorSession.stopPlayback();
		editorSession.clock.setFps(project.metadata.fps);
		const screen = await render(PreviewPlayer, { onedit: () => {} });
		screen.container.style.cssText = 'display:flex;width:960px;height:600px';
		try {
			const video = () => screen.container.querySelector('video');
			await expect.poll(() => video()?.readyState).toBeGreaterThanOrEqual(2);
			editorSession.clock.seek(60);
			await expect
				.poll(() => screen.container.querySelector('audio')?.currentTime ?? 0)
				.toBeCloseTo(2, 1);

			editorSession.startPlayback({ start: 60, end: 180 });
			await expect.poll(() => video()?.paused).toBe(false);
			await expect.poll(() => timelineStore.currentFrame).toBeGreaterThan(66);
			const playing = video()!;
			const stops: string[] = [];
			playing.addEventListener('pause', () => stops.push('pause'));
			timelineStore._updateItems([{ id: 'picture', patch: { transform: { opacity: 0.5 } } }]);
			await tick();
			await new Promise((resolve) => setTimeout(resolve, 200));
			expect(video()).toBe(playing);
			expect(stops).toEqual([]);
		} finally {
			editorSession.stopPlayback();
			await screen.unmount();
			mediaPool.clear();
			timelineStore.__resetForTesting();
			sequenceStore.reset();
			editorSession.project = null;
		}
	}
);
