/**
 * Tests for registered commands (`clip.stabilize`, `motion.follow`, `clip.hide`),
 * multi-item agent invocation, undo/redo, and inspector/agent exposure.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { EditorCommandRegistry } from './registry';
import { motionCommands } from './motion-commands';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { mediaPool } from '../media/pool.svelte';
import { seedCameraMotionCache } from '../media/source-motion/camera-motion-client';
import { applyFollowKeyframes } from '../timeline/actions/motion-stabilize';
import { inspectorSections } from '../inspector/inspector-sections';
import { inspectVideoItem } from '#lib/editor-agent/video-inspect.svelte.ts';
import type { CameraMotionTrack } from '../motion/types';

function makeMedia(id: string): MediaMetadata {
	return {
		id,
		storageType: 'workspace',
		fileName: `${id}.mp4`,
		fileSize: 1024,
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
	const samples = Array.from({ length: 60 }, (_, i) => ({
		time: i / 30,
		dx: i === 0 ? 0 : (Math.sin(i * 1.1) - Math.sin((i - 1) * 1.1)) * 0.025,
		dy: i === 0 ? 0 : (Math.cos(i * 1.3) - Math.cos((i - 1) * 1.3)) * 0.018,
		dTheta: 0,
		dLogScale: 0,
		inliers: 40,
		cut: false
	}));
	return { version: 1, width: 1920, height: 1080, fps: 30, duration: 2, samples };
}

describe('motionCommands (Steady, Follow, Hide)', () => {
	let registry: EditorCommandRegistry;

	beforeEach(() => {
		commandHistory.clearHistory();
		mediaPool.clear();
		timelineStore._setTracks([
			{
				id: 'v2',
				name: 'V2',
				kind: 'video',
				height: 80,
				locked: false,
				visible: true,
				muted: false,
				solo: false,
				order: 0
			},
			{
				id: 'v1',
				name: 'V1',
				kind: 'video',
				height: 80,
				locked: false,
				visible: true,
				muted: false,
				solo: false,
				order: 1
			}
		]);
		const m1 = makeMedia('m1');
		mediaPool.upsert(m1, 'ready');
		seedCameraMotionCache(m1, makeShakyTrack());

		timelineStore._setItems([
			{
				id: 'clip-1',
				trackId: 'v1',
				from: 0,
				durationInFrames: 30,
				label: 'Clip 1',
				type: 'video',
				mediaId: 'm1',
				sourceStart: 0,
				sourceEnd: 30,
				sourceDuration: 60,
				sourceFps: 30,
				sourceWidth: 1920,
				sourceHeight: 1080
			},
			{
				id: 'clip-2',
				trackId: 'v1',
				from: 30,
				durationInFrames: 30,
				label: 'Clip 2',
				type: 'video',
				mediaId: 'm1',
				sourceStart: 30,
				sourceEnd: 60,
				sourceDuration: 60,
				sourceFps: 30,
				sourceWidth: 1920,
				sourceHeight: 1080
			},
			{
				id: 'title-1',
				trackId: 'v2',
				from: 0,
				durationInFrames: 30,
				label: 'Label',
				type: 'text',
				text: 'Car',
				transform: { x: 0, y: -40, width: 200, height: 60 }
			}
		]);
		registry = new EditorCommandRegistry();
		registry.register(motionCommands);
	});

	it('exposes clip.stabilize, motion.follow, and clip.hide to agents', () => {
		const ids = registry.agentCommands().map((cmd) => cmd.id);
		expect(ids).toContain('clip.stabilize');
		expect(ids).toContain('motion.follow');
		expect(ids).toContain('clip.hide');
	});

	it('stabilizes multiple clips from the same cached source in one call and supports undo', async () => {
		const result = await registry.invoke('clip.stabilize', {
			itemIds: ['clip-1', 'clip-2'],
			strength: 0.8,
			lock: true
		});
		expect(result.ok).toBe(true);
		const clip1 = timelineStore.itemById.get('clip-1')!;
		const clip2 = timelineStore.itemById.get('clip-2')!;
		expect(clip1.stabilization?.enabled).toBe(true);
		expect(clip1.stabilization?.lock).toBe(true);
		expect(clip2.stabilization?.enabled).toBe(true);

		// One undo reverts both clips together.
		commandHistory.undo();
		expect(timelineStore.itemById.get('clip-1')!.stabilization).toBeUndefined();
		expect(timelineStore.itemById.get('clip-2')!.stabilization).toBeUndefined();
	});

	it('adds, updates, and removes multiple hide areas in one call and exposes them in item_inspect', async () => {
		const addResult = await registry.invoke('clip.hide', {
			itemId: 'clip-1',
			areas: [
				{
					id: 'plate',
					mode: 'blur',
					shape: 'rectangle',
					box: { x: 0.2, y: 0.3, width: 0.2, height: 0.1 },
					start: 0.1,
					end: 0.8
				},
				{
					id: 'screen',
					mode: 'cover',
					color: '#112233',
					box: { x: 0.6, y: 0.2, width: 0.25, height: 0.2 },
					start: 0,
					end: 1
				}
			]
		});
		expect(addResult.ok).toBe(true);
		const clip1 = timelineStore.itemById.get('clip-1')!;
		expect(clip1.hideAreas).toHaveLength(2);
		expect(clip1.hideAreas![0]!.mode).toBe('blur');
		expect(clip1.hideAreas![1]!.color).toBe('#112233');

		const sections = inspectorSections(clip1, {
			items: [clip1],
			sequenceItems: timelineStore.items
		}).map((s) => s.id);
		expect(sections).toContain('stabilize');
		expect(sections).toContain('follow');
		expect(sections).toContain('hide');

		const inspected = inspectVideoItem('clip-1');
		const hideSection = inspected.sections.find((s) => s.id === 'hide');
		expect(hideSection?.commands).toContain('clip.hide');

		// Remove one hide area and verify.
		const rmResult = await registry.invoke('clip.hide', {
			itemId: 'clip-1',
			removeIds: ['plate']
		});
		expect(rmResult.ok).toBe(true);
		expect(timelineStore.itemById.get('clip-1')!.hideAreas).toHaveLength(1);
	});

	it('writes position keyframes onto targets and zoom keyframes onto the clip in one undo step', () => {
		const samples = Array.from({ length: 16 }, (_, i) => ({
			time: i / 15,
			x: 0.2 + i * 0.03,
			y: 0.4,
			width: 0.1,
			height: 0.1,
			confidence: 0.95,
			lost: false
		}));
		const res = applyFollowKeyframes({
			sourceItemId: 'clip-1',
			samples,
			startFrame: 0,
			endFrame: 29,
			anchorFrame: 0,
			targetItemIds: ['title-1'],
			createZoom: true,
			zoom: 2,
			preserveOffset: true,
			canvasWidth: 1920,
			canvasHeight: 1080
		});
		expect(res.ok).toBe(true);
		const title = timelineStore.itemById.get('title-1')!;
		expect(title.vectorKeyframes?.position?.length).toBeGreaterThanOrEqual(2);
		const clip = timelineStore.itemById.get('clip-1')!;
		expect(clip.vectorKeyframes?.scale?.[0]?.value.x).toBe(2);

		commandHistory.undo();
		expect(timelineStore.itemById.get('title-1')!.vectorKeyframes).toBeUndefined();
		expect(timelineStore.itemById.get('clip-1')!.vectorKeyframes).toBeUndefined();
	});
});
