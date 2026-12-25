/**
 * Tests for registered commands (`clip.stabilize`, `motion.follow`, `clip.hide`),
 * multi-item agent invocation, undo/redo, and inspector/agent exposure.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { EditorCommandRegistry } from './registry';
import { motionCommands } from './motion-commands';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { mediaPool } from '../media/pool.svelte';
import { seedCameraMotionCache } from '../media/source-motion/camera-motion-client';
import * as objectTrackerClient from '../media/source-motion/object-tracker-client';
import { applyFollowKeyframes } from '../timeline/actions/motion-stabilize';
import { inspectorSections } from '../inspector/inspector-sections';
import { inspectVideoItem } from '#lib/editor-agent/video-inspect.svelte.ts';
import { isStabilizationOutOfMeasuredRange } from '../motion/stabilize-math';
import { decodeCameraMotionTrack } from '../motion/compact-track';
import { resolveHideAreasAtTime } from '../motion/hide-render';
import { createCompoundClip, dissolveCompoundClip } from '../sequences/sequence-actions';
import { buildCameraGroup, cameraGroupPieces, switchCamera } from '../multicam/multicam-actions';
import { cameraGroup } from '../multicam/angles';
import { copyTimelineItems, planTimelineClipboardPaste } from '../timeline/item-clipboard';
import { duplicateItems } from '../timeline/actions/items';
import { replaceClipWithEnhancedMedia } from '../timeline/actions/replace-clip-media';
import { setKeptRanges } from '../timeline/actions/quick-trim';
import { joinedTimelineItem } from '../timeline/join-items';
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

	it('never shrinks hideAreas on trim/extend and shares the reference across splits', async () => {
		const longMedia = { ...makeMedia('m-long'), duration: 6 };
		mediaPool.upsert(longMedia, 'ready');
		timelineStore._setItems([
			{
				id: 'long-1',
				trackId: 'v1',
				from: 0,
				durationInFrames: 180,
				label: 'Long',
				type: 'video',
				mediaId: 'm-long',
				sourceStart: 0,
				sourceEnd: 180,
				sourceDuration: 180,
				sourceFps: 30,
				sourceWidth: 1920,
				sourceHeight: 1080
			}
		]);
		const add = await registry.invoke('clip.hide', {
			itemId: 'long-1',
			areas: [{ id: 'plate', mode: 'cover', box: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 } }]
		});
		expect(add.ok).toBe(true);
		const originalAreas = timelineStore.itemById.get('long-1')!.hideAreas!;
		expect(originalAreas[0]!.start).toBeUndefined();
		expect(originalAreas[0]!.end).toBeUndefined();

		// Trim down to [2s..4s], then drag edges back out to [0s..6s].
		timelineStore._updateItems([
			{ id: 'long-1', patch: { from: 60, durationInFrames: 60, sourceStart: 60, sourceEnd: 120 } }
		]);
		timelineStore._updateItems([
			{ id: 'long-1', patch: { from: 0, durationInFrames: 180, sourceStart: 0, sourceEnd: 180 } }
		]);
		const restored = timelineStore.itemById.get('long-1')!;
		expect(restored.hideAreas).toBe(originalAreas);
		expect(resolveHideAreasAtTime(restored.hideAreas, 0.5)).toHaveLength(1);
		expect(resolveHideAreasAtTime(restored.hideAreas, 5.5)).toHaveLength(1);

		// Split shares the exact hideAreas array reference between both halves.
		const split = timelineStore._splitItem('long-1', 90);
		expect(split).not.toBeNull();
		expect(split!.leftItem.hideAreas).toBe(originalAreas);
		expect(split!.rightItem.hideAreas).toBe(originalAreas);
	});

	it('reports whole range lost and widens box when object tracker returns no result for an area', async () => {
		const spy = vi.spyOn(objectTrackerClient, 'trackObjectsInSource').mockResolvedValueOnce({
			results: {}
		});
		try {
			const res = await registry.invoke('clip.hide', {
				itemId: 'clip-1',
				areas: [
					{
						id: 'missing-track',
						mode: 'blur',
						box: { x: 0.3, y: 0.3, width: 0.15, height: 0.15 },
						follow: true
					}
				]
			});
			expect(res.ok).toBe(true);
			if (!res.ok) return;
			const area = timelineStore.itemById.get('clip-1')!.hideAreas![0]!;
			expect(area.lostRanges).toHaveLength(1);
			expect(area.path?.length).toBeGreaterThanOrEqual(2);
			expect(area.path![0]!.lost).toBe(true);
			expect(area.path![0]!.width).toBeGreaterThan(0.15 * 1.2);
			expect('warnings' in res && Array.isArray(res.warnings) ? res.warnings : []).toHaveLength(1);
		} finally {
			spy.mockRestore();
		}
	});

	it('carries hiding across multicam switches, compounds, paste, duplicate, replace media, quick trim, and join', async () => {
		const camA = { ...makeMedia('cam-a'), duration: 4 };
		const camB = { ...makeMedia('cam-b'), duration: 4 };
		mediaPool.upsert(camA, 'ready');
		mediaPool.upsert(camB, 'ready');

		const groupComp = buildCameraGroup(
			[
				{ media: camA, name: 'Cam A', offsetSeconds: 0, driftPpm: 0 },
				{ media: camB, name: 'Cam B', offsetSeconds: 0, driftPpm: 0 }
			],
			{ name: 'Interview', fps: 30, width: 1920, height: 1080 }
		);
		sequenceStore.addComposition(groupComp, false);
		const placed = cameraGroupPieces(groupComp, {
			from: 0,
			videoTrackId: 'v1',
			fps: 30
		});
		timelineStore._setItems(placed.items);
		const pieceId = placed.items[0]!.id;
		const parsedGroup = cameraGroup(groupComp)!;
		const angleA = parsedGroup.angles[0]!;
		const angleB = parsedGroup.angles[1]!;

		// Hide an area on Cam A.
		const hideRes = await registry.invoke('clip.hide', {
			itemId: pieceId,
			areas: [{ id: 'face-a', mode: 'cover', box: { x: 0.4, y: 0.2, width: 0.2, height: 0.2 } }]
		});
		expect(hideRes.ok).toBe(true);

		// Switch second half to Cam B -> Cam B must NOT inherit Cam A's hiding.
		const switchedB = switchCamera(pieceId, angleB, 60);
		expect(switchedB).not.toBeNull();
		const pieceB = timelineStore.itemById.get(switchedB!.itemId)!;
		expect(pieceB.hideAreas).toBeUndefined();

		// Switch that piece back to Cam A -> Cam A's hiding returns.
		const switchedBack = switchCamera(pieceB.id, angleA);
		expect(switchedBack).not.toBeNull();
		const pieceARestored = timelineStore.itemById.get(switchedBack!.itemId)!;
		expect(pieceARestored.hideAreas?.some((a) => a.id === 'face-a')).toBe(true);

		// Even if ALL Cam A pieces are switched away to Cam B and then back to Cam A, hiding survives.
		const allB = switchCamera(pieceARestored.id, angleB);
		expect(timelineStore.itemById.get(allB!.itemId)!.hideAreas).toBeUndefined();
		const backA = switchCamera(allB!.itemId, angleA);
		expect(
			timelineStore.itemById.get(backA!.itemId)!.hideAreas?.some((a) => a.id === 'face-a')
		).toBe(true);

		// Compound clip create + dissolve keeps hiding.
		const compId = createCompoundClip([backA!.itemId], 'Compound');
		expect(compId).not.toBeNull();
		const nested = sequenceStore.compositionById.get(compId!)!;
		expect(nested.items[0]!.hideAreas?.some((a) => a.id === 'face-a')).toBe(true);
		const wrapper = timelineStore.items.find((i) => i.compositionId === compId)!;
		const restoredIds = dissolveCompoundClip(wrapper.id);
		const dissolved = timelineStore.itemById.get(restoredIds[0]!)!;
		expect(dissolved.hideAreas?.some((a) => a.id === 'face-a')).toBe(true);

		// Paste & Duplicate preserve hiding.
		const copied = copyTimelineItems([dissolved]);
		const pasted = planTimelineClipboardPaste({
			clipboard: copied,
			currentFrame: 200,
			existingItems: timelineStore.items,
			tracks: timelineStore.tracks,
			activeTrackId: 'v1'
		});
		expect(pasted[0]!.hideAreas?.some((a) => a.id === 'face-a')).toBe(true);
		const dupIds = duplicateItems([dissolved.id]);
		expect(timelineStore.itemById.get(dupIds[0]!)!.hideAreas?.some((a) => a.id === 'face-a')).toBe(
			true
		);

		// Replace media keeps hiding.
		const enhanced = { ...camA, id: 'cam-a-upscaled', width: 3840, height: 2160 };
		mediaPool.upsert(enhanced, 'ready');
		expect(replaceClipWithEnhancedMedia(dissolved.id, enhanced)).toBe(true);
		expect(
			timelineStore.itemById.get(dissolved.id)!.hideAreas?.some((a) => a.id === 'face-a')
		).toBe(true);

		// Quick trim preserves hiding onto newly created kept-range clips.
		expect(
			setKeptRanges(enhanced, [
				{ start: 0.5, end: 1.5 },
				{ start: 2.0, end: 3.0 }
			])
		).toBe(true);
		const trimmedClips = timelineStore.items.filter((i) => i.mediaId === enhanced.id);
		expect(trimmedClips).toHaveLength(2);
		expect(trimmedClips.every((c) => c.hideAreas?.some((a) => a.id === 'face-a'))).toBe(true);

		// Joining clips merges hide areas added on the right half.
		const leftHalf = {
			...trimmedClips[0]!,
			from: 0,
			durationInFrames: 30,
			sourceStart: 0,
			sourceEnd: 30,
			originId: 'orig-join'
		};
		const rightHalf = {
			...trimmedClips[0]!,
			id: 'right-half',
			from: 30,
			durationInFrames: 30,
			sourceStart: 30,
			sourceEnd: 60,
			originId: 'orig-join',
			hideAreas: [
				...(leftHalf.hideAreas ?? []),
				{
					id: 'right-only',
					mode: 'blur' as const,
					box: { x: 0.1, y: 0.1, width: 0.1, height: 0.1 }
				}
			]
		};
		const joined = joinedTimelineItem([leftHalf, rightHalf]);
		expect(joined?.hideAreas?.map((a) => a.id)).toContain('right-only');
	});

	it('pads steady slices by 2 s, preserves them on trim, and flags out-of-range extensions until measured again', async () => {
		const longMedia = { ...makeMedia('m-6s'), duration: 6 };
		const samples = Array.from({ length: 180 }, (_, i) => ({
			time: i / 30,
			dx: i === 0 ? 0 : (Math.sin(i * 1.1) - Math.sin((i - 1) * 1.1)) * 0.02,
			dy: 0,
			dTheta: 0,
			dLogScale: 0,
			inliers: 40,
			cut: false
		}));
		mediaPool.upsert(longMedia, 'ready');
		seedCameraMotionCache(longMedia, {
			version: 1,
			width: 1920,
			height: 1080,
			fps: 30,
			duration: 6,
			samples
		});
		timelineStore._setItems([
			{
				id: 'mid-clip',
				trackId: 'v1',
				from: 0,
				durationInFrames: 30,
				label: 'Mid',
				type: 'video',
				mediaId: 'm-6s',
				sourceStart: 75, // 2.5s
				sourceEnd: 105, // 3.5s
				sourceDuration: 180,
				sourceFps: 30
			}
		]);

		const res = await registry.invoke('clip.stabilize', { itemId: 'mid-clip', strength: 0.8 });
		expect(res.ok).toBe(true);
		const measured = timelineStore.itemById.get('mid-clip')!;
		const storedTrack = measured.stabilization!.track!;
		expect(storedTrack.version).toBe(2);
		const slice = decodeCameraMotionTrack(storedTrack);
		// 2 s padding on each side of [2.5s, 3.5s] => covers ~[0.5s, 5.5s].
		expect(slice.samples[0]!.time).toBeLessThanOrEqual(0.6);
		expect(slice.samples.at(-1)!.time).toBeGreaterThanOrEqual(5.4);
		expect(isStabilizationOutOfMeasuredRange(measured, 30)).toBe(false);

		// Trimming shorter must NOT discard the padded slice.
		timelineStore._updateItems([
			{ id: 'mid-clip', patch: { durationInFrames: 12, sourceStart: 84, sourceEnd: 96 } }
		]);
		expect(
			decodeCameraMotionTrack(timelineStore.itemById.get('mid-clip')!.stabilization!.track!).samples
				.length
		).toBe(slice.samples.length);

		// Extending all the way to [0s, 6s] leaves the padded [0.5s, 5.5s] slice.
		timelineStore._updateItems([
			{ id: 'mid-clip', patch: { durationInFrames: 180, sourceStart: 0, sourceEnd: 180 } }
		]);
		const extended = timelineStore.itemById.get('mid-clip')!;
		expect(isStabilizationOutOfMeasuredRange(extended, 30)).toBe(true);

		// "Measure again" re-slices from the cached full track instantly.
		const refresh = await registry.invoke('clip.stabilize', { itemId: 'mid-clip', strength: 0.8 });
		expect(refresh.ok).toBe(true);
		expect(isStabilizationOutOfMeasuredRange(timelineStore.itemById.get('mid-clip')!, 30)).toBe(
			false
		);
	});

	it('reports skipped locked sibling pieces when hiding an area on a multicam camera', async () => {
		const camA = { ...makeMedia('cam-a-lock'), duration: 4 };
		const camB = { ...makeMedia('cam-b-lock'), duration: 4 };
		mediaPool.upsert(camA, 'ready');
		mediaPool.upsert(camB, 'ready');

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
			},
			{
				id: 'v2',
				name: 'V2',
				kind: 'video',
				height: 80,
				locked: true,
				visible: true,
				muted: false,
				solo: false,
				order: 1
			}
		]);
		timelineStore._setItems([
			{
				id: 'piece-a1',
				trackId: 'v1',
				from: 0,
				durationInFrames: 45,
				label: 'Cam A 1',
				type: 'video',
				mediaId: camA.id,
				sourceStart: 0,
				sourceEnd: 45,
				sourceDuration: 120,
				sourceFps: 30,
				multicam: { groupId: 'mc-lock', angleId: 'ang-a' }
			},
			{
				id: 'piece-a2-locked',
				trackId: 'v2',
				from: 60,
				durationInFrames: 45,
				label: 'Cam A 2 (locked)',
				type: 'video',
				mediaId: camA.id,
				sourceStart: 60,
				sourceEnd: 105,
				sourceDuration: 120,
				sourceFps: 30,
				multicam: { groupId: 'mc-lock', angleId: 'ang-a' }
			}
		]);

		const res = await registry.invoke('clip.hide', {
			itemId: 'piece-a1',
			areas: [{ id: 'badge', mode: 'cover', box: { x: 0.2, y: 0.2, width: 0.2, height: 0.2 } }]
		});
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(timelineStore.itemById.get('piece-a1')!.hideAreas?.map((a) => a.id)).toEqual(['badge']);
		// Locked sibling stays untouched and is explicitly reported back.
		expect(timelineStore.itemById.get('piece-a2-locked')!.hideAreas).toBeUndefined();
		// SAFETY: clip.hide returns skippedLockedIds, warnings, and notice on success.
		const out = res as { skippedLockedIds?: string[]; warnings?: string[]; notice?: string };
		expect(out.skippedLockedIds).toEqual(['piece-a2-locked']);
		expect(out.notice).toContain('1');
		expect(out.warnings?.some((w) => w.includes('piece-a2-locked'))).toBe(true);
	});

	it('returns specific messages for locked tracks, non-video items, and missing targets', async () => {
		const nonVideo = await registry.invoke('clip.stabilize', { itemId: 'title-1' });
		expect(nonVideo.ok).toBe(false);
		if (!nonVideo.ok) expect(nonVideo.message).toMatch(/video clip/i);

		const missing = await registry.invoke('clip.hide', { itemId: 'does-not-exist' });
		expect(missing.ok).toBe(false);
		if (!missing.ok) expect(missing.message).toMatch(/select a video clip/i);

		timelineStore._setTracks(
			timelineStore.tracks.map((t) => (t.id === 'v1' ? { ...t, locked: true } : t))
		);
		const locked = await registry.invoke('clip.hide', {
			itemId: 'clip-1',
			areas: [{ mode: 'cover', box: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 } }]
		});
		expect(locked.ok).toBe(false);
		if (!locked.ok) expect(locked.message).toMatch(/unlock/i);
	});
});
