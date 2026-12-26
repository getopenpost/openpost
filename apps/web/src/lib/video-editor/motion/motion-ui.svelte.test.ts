/**
 * Browser UI tests for Steady, Follow, Hide inspector sections and the
 * Recorder Hide panel (rendering, keyboard/pointer interaction, inline warnings).
 */
import { describe, expect, it, beforeEach } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { editorCommands } from '../commands/registry.ts';
import { motionCommands } from '../commands/motion-commands.ts';
import { timelineStore } from '../timeline/stores/timeline-store.svelte.ts';
import { commandHistory } from '../timeline/commands/command-store.svelte.ts';
import { mediaPool } from '../media/pool.svelte.ts';
import { seedCameraMotionCache } from '../media/source-motion/camera-motion-client.ts';
import { motionSession } from './motion-session.svelte.ts';
import { decodeCameraMotionTrack } from './compact-track.ts';
import StabilizeSection from '../components/inspector/stabilize-section.svelte';
import HideSection from '../components/inspector/hide-section.svelte';
import MotionBoxOverlay from '../components/motion/motion-box-overlay.fixture.svelte';
import FollowSection from '../components/inspector/follow-section.svelte';
import RecorderHidePanel, { fittedPictureRect } from '../recorder/recorder-hide-panel.svelte';
import type { CameraMotionTrack } from './types.ts';

function makeMedia(id: string): MediaMetadata {
	return {
		id,
		storageType: 'workspace',
		fileName: `${id}.mp4`,
		fileSize: 2048,
		mimeType: 'video/mp4',
		duration: 2,
		width: 1920,
		height: 1080,
		fps: 30,
		codec: 'avc1',
		bitrate: 4_000_000,
		hasAudio: false,
		tags: ['video']
	};
}

function makeShakyTrack(): CameraMotionTrack {
	return {
		version: 1,
		width: 1920,
		height: 1080,
		fps: 30,
		duration: 2,
		samples: Array.from({ length: 60 }, (_, i) => ({
			time: i / 30,
			dx: i === 0 ? 0 : (Math.sin(i * 1.1) - Math.sin((i - 1) * 1.1)) * 0.02,
			dy: i === 0 ? 0 : (Math.cos(i * 1.2) - Math.cos((i - 1) * 1.2)) * 0.015,
			dTheta: 0,
			dLogScale: 0,
			inliers: 40,
			cut: false
		}))
	};
}

describe('Steady, Follow, and Hide UI controls', () => {
	let unregister: (() => void) | null = null;

	beforeEach(() => {
		unregister?.();
		commandHistory.clearHistory();
		mediaPool.clear();
		motionSession.reset();
		timelineStore._setTracks([
			{
				id: 'v1',
				name: 'V1',
				kind: 'video',
				height: 80,
				locked: false,
				visible: true,
				muted: false,
				solo: false,
				order: 0
			}
		]);
		const media = makeMedia('m-ui');
		mediaPool.upsert(media, 'ready');
		seedCameraMotionCache(media, makeShakyTrack());
		timelineStore._setItems([
			{
				id: 'clip-ui',
				trackId: 'v1',
				from: 0,
				durationInFrames: 60,
				label: 'Handheld',
				type: 'video',
				mediaId: 'm-ui',
				sourceStart: 0,
				sourceEnd: 60,
				sourceDuration: 60,
				sourceFps: 30,
				sourceWidth: 1920,
				sourceHeight: 1080
			}
		]);
		unregister = editorCommands.register(motionCommands);
	});

	it('enables Steady from the inspector switch and displays Crop readout and Keep still', async () => {
		const clip = timelineStore.itemById.get('clip-ui')!;
		const view = render(StabilizeSection, {
			items: [clip],
			defaultOpen: true,
			onedit: () => {}
		});
		const toggle = view.getByRole('switch', { name: 'Steady' });
		await userEvent.click(toggle);
		await expect
			.poll(() => timelineStore.itemById.get('clip-ui')?.stabilization?.enabled)
			.toBe(true);
		const updated = timelineStore.itemById.get('clip-ui')!;

		view.rerender({ items: [updated], defaultOpen: true, onedit: () => {} });
		await expect.element(view.getByText(/Crop \d+%/)).toBeVisible();
		await expect.element(view.getByRole('switch', { name: 'Keep still' })).toBeVisible();
	});

	it('displays Hide section lost-track warning with Fix from here button', async () => {
		const clip = {
			...timelineStore.itemById.get('clip-ui')!,
			hideAreas: [
				{
					id: 'plate-1',
					mode: 'blur' as const,
					shape: 'rectangle' as const,
					strength: 0.7,
					color: '#000000',
					box: { x: 0.2, y: 0.3, width: 0.2, height: 0.1 },
					follow: true,
					path: [
						{ time: 0, x: 0.2, y: 0.3, width: 0.2, height: 0.1 },
						{ time: 2, x: 0.25, y: 0.3, width: 0.2, height: 0.1 }
					],
					lostRanges: [{ start: 0.8, end: 1.2 }],
					enabled: true
				}
			]
		};
		const view = render(HideSection, {
			item: clip,
			defaultOpen: true,
			onedit: () => {}
		});
		await expect.element(view.getByText(/Whole clip/)).toBeVisible();
		await expect.element(view.getByText(/Tracking lost at 0\.8 s/)).toBeVisible();
		await expect.element(view.getByRole('button', { name: 'Fix from here' })).toBeVisible();
	});

	it('shows Measure again when a stabilized clip extends past its stored motion slice', async () => {
		const media = makeMedia('m-ui');
		const fullTrack = makeShakyTrack();
		seedCameraMotionCache(media, fullTrack);
		const partialTrack = {
			...fullTrack,
			samples: fullTrack.samples.filter((s) => s.time >= 0.4 && s.time <= 1.2)
		};
		timelineStore._updateItems([
			{
				id: 'clip-ui',
				patch: {
					stabilization: { enabled: true, strength: 0.8, lock: false, track: partialTrack }
				}
			}
		]);
		const clip = timelineStore.itemById.get('clip-ui')!;
		const view = render(StabilizeSection, {
			items: [clip],
			defaultOpen: true,
			onedit: () => {}
		});
		const measureBtn = view.getByRole('button', { name: 'Measure again' });
		await expect.element(measureBtn).toBeVisible();
		await userEvent.click(measureBtn);
		const measured = () =>
			decodeCameraMotionTrack(timelineStore.itemById.get('clip-ui')!.stabilization!.track!).samples;
		await expect.poll(() => measured()[0]!.time).toBeLessThanOrEqual(0.05);
		expect(measured().at(-1)!.time).toBeGreaterThanOrEqual(1.9);
	});

	it('activates box drawing mode from Follow section', async () => {
		const clip = timelineStore.itemById.get('clip-ui')!;
		const view = render(FollowSection, {
			item: clip,
			defaultOpen: true,
			onedit: () => {}
		});
		await userEvent.click(view.getByRole('button', { name: 'Draw box' }));
		expect(motionSession.boxMode).toEqual({
			kind: 'follow',
			itemId: 'clip-ui',
			resumeFromFrame: undefined
		});
	});

	it('hides the drawn area although the preview takes the clip away with the drawing mode', async () => {
		motionSession.boxMode = { kind: 'hide', itemId: 'clip-ui' };
		const view = render(MotionBoxOverlay);
		view.getByRole('button').element().focus();
		await userEvent.keyboard('{Enter}');
		await expect.poll(() => timelineStore.itemById.get('clip-ui')?.hideAreas).toHaveLength(1);
		expect(motionSession.boxMode).toBeNull();
	});

	it('lets Recorder users draw a hide area with solid cover default and fits letterboxed video rects', async () => {
		// 16:10 video inside a 16:9 stage is pillarboxed horizontally.
		const pillar = fittedPictureRect(1600, 900, 1600, 1000);
		expect(pillar.left).toBeCloseTo(80, 1);
		expect(pillar.top).toBeCloseTo(0, 1);
		expect(pillar.width).toBeCloseTo(1440, 1);
		expect(pillar.height).toBeCloseTo(900, 1);

		// Ultrawide 21:9 inside 16:9 stage is letterboxed vertically.
		const ultra = fittedPictureRect(1600, 900, 2560, 1080);
		expect(ultra.left).toBeCloseTo(0, 1);
		expect(ultra.top).toBeCloseTo(112.5, 1);
		expect(ultra.width).toBeCloseTo(1600, 1);
		expect(ultra.height).toBeCloseTo(675, 1);

		const view = render(RecorderHidePanel, {
			videoUrl: '',
			blob: new Blob([], { type: 'video/webm' }),
			fileName: 'recording-screen.webm',
			onclose: () => {}
		});
		await userEvent.click(view.getByRole('button', { name: 'Draw box' }));
		const overlay = view.getByRole('button', {
			name: /Drag a box over the area to hide/
		});
		await userEvent.click(overlay);
		await expect.element(view.getByRole('button', { name: /Area 1 \(Whole clip\)/ })).toBeVisible();
		// Solid cover is the default mode in Recorder (Color control is rendered).
		await expect.element(view.getByText('Color')).toBeVisible();
		await expect.element(view.getByRole('button', { name: 'Apply and download' })).toBeEnabled();
	});
});
