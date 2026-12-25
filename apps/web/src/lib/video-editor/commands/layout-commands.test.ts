import { beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineItem, TimelineTrack } from '../project/types';
import { EditorCommandRegistry } from './registry';
import { commandReceiptItemsSchema, layoutCommands } from './layout-commands';
import { mediaPool } from '../media/pool.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { transitionsStore } from '../timeline/actions/transitions-store.svelte';
import { resolveKeyframedItemAt } from '../timeline/animated-properties';

function makeTrack(id: string, kind: 'video' | 'audio', order: number): TimelineTrack {
	return {
		id,
		name: id,
		kind,
		height: 60,
		locked: false,
		visible: true,
		muted: false,
		solo: false,
		order
	};
}

function makeMedia(overrides: Partial<MediaMetadata> & { id: string }): MediaMetadata {
	const isImage = overrides.tags?.includes('image') ?? false;
	const isAudio = overrides.tags?.includes('audio') ?? false;
	return {
		storageType: 'workspace',
		fileName: `${overrides.id}.${isImage ? 'jpg' : isAudio ? 'mp3' : 'mp4'}`,
		fileSize: 1000,
		mimeType: isImage ? 'image/jpeg' : isAudio ? 'audio/mpeg' : 'video/mp4',
		duration: isImage ? 0 : 10,
		width: isAudio ? 0 : 1920,
		height: isAudio ? 0 : 1080,
		fps: isImage || isAudio ? 0 : 30,
		codec: isAudio ? '' : 'h264',
		bitrate: 1000,
		hasAudio: !isImage,
		tags: [isImage ? 'image' : isAudio ? 'audio' : 'video'],
		...overrides
	};
}

function resetEditor(width = 1920, height = 1080, fps = 30) {
	commandHistory.clearHistory();
	mediaPool.clear();
	const tracks = [makeTrack('v1', 'video', 0), makeTrack('a1', 'audio', 1)];
	sequenceStore.load({ tracks, items: [], transitions: [], markers: [] }, { width, height, fps });
	timelineStore._setTracks(tracks);
	timelineStore._setItems([]);
	transitionsStore.setAll([]);
	timelineStore._setCurrentFrame(0);
}

describe('layout.apply and photos.slideshow commands', () => {
	let registry: EditorCommandRegistry;

	beforeEach(() => {
		resetEditor(1920, 1080, 30);
		registry = new EditorCommandRegistry();
		registry.register(layoutCommands);
	});

	it('exposes both layout.apply and photos.slideshow to agents with schemas and descriptions', () => {
		const agentIds = registry.agentCommands().map((cmd) => cmd.id);
		expect(agentIds).toContain('layout.apply');
		expect(agentIds).toContain('photos.slideshow');
		expect(registry.agentCommand('layout.apply')?.description).toBeTruthy();
		expect(registry.agentCommand('photos.slideshow')?.description).toBeTruthy();
	});

	it('places media as a split screen in one step with shortest length and single audio source', async () => {
		const phone = makeMedia({
			id: 'phone',
			fileName: 'phone.mp4',
			width: 1080,
			height: 1920,
			duration: 6,
			hasAudio: true
		});
		const screen = makeMedia({
			id: 'screen',
			fileName: 'screen.mp4',
			width: 1920,
			height: 1080,
			duration: 12,
			hasAudio: true
		});
		mediaPool.upsert(phone, 'ready');
		mediaPool.upsert(screen, 'ready');
		timelineStore._setCurrentFrame(90); // 3s playhead

		const result = await registry.invoke('layout.apply', {
			media: ['phone.mp4', 'screen.mp4'],
			layout: 'vertical-beside-wide',
			gap: 16,
			cornerRadius: 12,
			soundFrom: 1
		});

		expect(result.ok).toBe(true);
		const { items } = commandReceiptItemsSchema.parse(result);
		expect(items).toHaveLength(2);
		expect(items[0]!.start).toBe(3);
		expect(items[0]!.duration).toBe(6); // shortest clip (6s)
		expect(items[1]!.start).toBe(3);
		expect(items[1]!.duration).toBe(6);

		const placedPhone = timelineStore.itemById.get(items[0]!.id)!;
		const placedScreen = timelineStore.itemById.get(items[1]!.id)!;
		expect(placedPhone.trackId).not.toBe(placedScreen.trackId);
		expect(placedPhone.volume).toBe(0);
		expect(placedScreen.volume).toBe(1);
		expect(placedPhone.transform?.height).toBe(1080);
		expect(placedScreen.transform?.height).toBe(1080);
		expect(placedScreen.transform?.cornerRadius).toBe(12);
		expect(placedScreen.crop?.refit).toBe(true);

		// One undo removes both clips cleanly.
		commandHistory.undo();
		expect(timelineStore.items).toHaveLength(0);
	});

	it('refuses a sound source that is not one of the clips, and keeps the level of the chosen one', async () => {
		for (const id of ['left', 'right']) {
			mediaPool.upsert(makeMedia({ id, fileName: `${id}.mp4`, hasAudio: true }), 'ready');
		}
		const refused = await registry.invoke('layout.apply', {
			media: ['left.mp4', 'right.mp4'],
			soundFrom: 'middle.mp4'
		});
		expect(refused).toMatchObject({ ok: false, code: 'invalid_arguments' });
		expect(timelineStore.items).toHaveLength(0);

		const placed = commandReceiptItemsSchema.parse(
			await registry.invoke('layout.apply', {
				media: ['left.mp4', 'right.mp4'],
				soundFrom: 'right.mp4'
			})
		);
		const [left, right] = placed.items.map((item) => item.id);
		expect(timelineStore.itemById.get(left!)?.volume).toBe(0);
		expect(timelineStore.itemById.get(right!)?.volume).toBe(1);

		timelineStore._updateItems([{ id: right!, patch: { volume: 0.4 } }]);
		await registry.invoke('layout.apply', {
			itemIds: [left!, right!],
			layout: 'stacked',
			soundFrom: 1
		});
		expect(timelineStore.itemById.get(right!)?.volume).toBe(0.4);
	});

	it('says when there was no music to fit', async () => {
		mediaPool.upsert(makeMedia({ id: 'p', fileName: 'p.jpg', tags: ['image'] }), 'ready');
		const result = await registry.invoke('photos.slideshow', {
			media: ['p.jpg'],
			fitToMusic: true
		});
		expect(result).toMatchObject({ ok: true, fittedToMusic: false, durationSeconds: 4 });
	});

	it('ensures PiP overlay track sits above the main clip and supports fill-the-sides modes', async () => {
		// Put main on track order 0 (top) and cam on track order 1 (bottom) deliberately.
		const topTrack = makeTrack('v-top', 'video', 0);
		const bottomTrack = makeTrack('v-bottom', 'video', 1);
		timelineStore._setTracks([topTrack, bottomTrack]);
		const main: TimelineItem = {
			id: 'main',
			trackId: topTrack.id,
			from: 0,
			durationInFrames: 120,
			label: 'Main',
			type: 'video',
			sourceWidth: 1920,
			sourceHeight: 1080
		};
		const cam: TimelineItem = {
			id: 'cam',
			trackId: bottomTrack.id,
			from: 0,
			durationInFrames: 120,
			label: 'Cam',
			type: 'video',
			sourceWidth: 1920,
			sourceHeight: 1080
		};
		timelineStore._setItems([main, cam]);

		const pipResult = await registry.invoke('layout.apply', {
			itemIds: ['main', 'cam'],
			layout: 'pip-tl',
			gap: 32,
			cornerRadius: 20
		});
		expect(pipResult.ok).toBe(true);

		const mainAfter = timelineStore.itemById.get('main')!;
		const camAfter = timelineStore.itemById.get('cam')!;
		const mainOrder = timelineStore.tracks.find((t) => t.id === mainAfter.trackId)!.order;
		const camOrder = timelineStore.tracks.find((t) => t.id === camAfter.trackId)!.order;
		// Smaller order paints later (on top).
		expect(camOrder).toBeLessThan(mainOrder);
		expect(camAfter.transform?.cornerRadius).toBe(20);

		// Fill the sides with blurred copy and plain colour on a single vertical clip.
		resetEditor(1920, 1080, 30);
		const vertical = makeMedia({
			id: 'vert',
			fileName: 'vert.mp4',
			width: 1080,
			height: 1920,
			duration: 5
		});
		mediaPool.upsert(vertical, 'ready');

		const blurResult = await registry.invoke('layout.apply', {
			media: ['vert'],
			layout: 'side-fill-blur'
		});
		expect(blurResult.ok).toBe(true);
		const { items: blurItems } = commandReceiptItemsSchema.parse(blurResult);
		expect(blurItems.map((i) => i.role)).toEqual(['cell', 'backdrop']);
		const fg = timelineStore.itemById.get(blurItems[0]!.id)!;
		const bg = timelineStore.itemById.get(blurItems[1]!.id)!;
		expect(fg.transform?.width).toBe(608);
		expect(fg.transform?.height).toBe(1080);
		expect(bg.transform?.width).toBe(1920);
		expect(bg.transform?.height).toBe(1080);
		expect(bg.crop?.refit).toBe(true);
		expect(bg.volume).toBe(0);
		expect(bg.effects?.[0]?.effectId).toBe('gpu-gaussian-blur');
		const fgOrder = timelineStore.tracks.find((t) => t.id === fg.trackId)!.order;
		const bgOrder = timelineStore.tracks.find((t) => t.id === bg.trackId)!.order;
		expect(bgOrder).toBeGreaterThan(fgOrder);
	});

	it('builds a 60-photo slideshow in one call and one undo with ordering, pairing, varied motion, and music fit', async () => {
		const music = makeMedia({
			id: 'song',
			fileName: 'song.mp3',
			duration: 90,
			tags: ['audio'],
			hasAudio: true
		});
		mediaPool.upsert(music, 'ready');

		const photoIds: string[] = [];
		for (let i = 0; i < 60; i += 1) {
			// Mix portrait and landscape so pairs and lone portraits both happen.
			// Pattern per 5 photos: P, P (pair), L (single), P (lone -> blur), L (single)
			// Over 60 photos (12 groups of 5): 12 pairs (24 photos), 12 lone portraits, 24 landscapes => 48 slides.
			const mod = i % 5;
			const isPortrait = mod === 0 || mod === 1 || mod === 3;
			const id = `photo-${i}`;
			photoIds.push(id);
			mediaPool.upsert(
				makeMedia({
					id,
					fileName: `IMG_${i + 1}.jpg`,
					width: isPortrait ? 1080 : 1920,
					height: isPortrait ? 1620 : 1080,
					tags: ['image'],
					recordedAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString()
				}),
				'ready'
			);
		}

		// Pass photos in reverse order and request date-taken ordering + music fit!
		const result = await registry.invoke('photos.slideshow', {
			media: [...photoIds].reverse(),
			order: 'date-taken',
			movement: 'gentle',
			transition: 'fade',
			pairPortraits: true,
			fitToMusic: true,
			music: 'song.mp3'
		});

		expect(result.ok).toBe(true);
		const receipt = commandReceiptItemsSchema
			.extend({
				slideCount: z.number(),
				durationSeconds: z.number(),
				pairedSlides: z.number(),
				blurredSlides: z.number()
			})
			.parse(result);
		expect(receipt.slideCount).toBe(48);
		expect(receipt.pairedSlides).toBe(12);
		expect(receipt.blurredSlides).toBe(12);
		expect(receipt.durationSeconds).toBe(90);

		const photoReceipts = receipt.items.filter((entry) => entry.role === 'photo');
		expect(photoReceipts).toHaveLength(60);
		// Sorted by date-taken ascending: photo-0 first, photo-59 last.
		expect(photoReceipts[0]!.mediaId).toBe('photo-0');
		expect(photoReceipts[59]!.mediaId).toBe('photo-59');

		// Last slide ends at the exact music end frame (90 * 30 = 2700).
		const lastPhoto = timelineStore.itemById.get(photoReceipts[59]!.id)!;
		expect(lastPhoto.from + lastPhoto.durationInFrames).toBe(2700);

		// Check gentle motion keyframes use named easing 'smooth' and preserve crop.refit at mid-frame.
		const firstItem = timelineStore.itemById.get(photoReceipts[0]!.id)!;
		const secondItem = timelineStore.itemById.get(photoReceipts[1]!.id)!;
		expect(firstItem.keyframes?.cropLeft?.easings).toEqual(['smooth', 'smooth']);
		expect(secondItem.keyframes?.cropLeft?.easings).toEqual(['smooth', 'smooth']);
		// Paired neighbours have different motion profiles (zoom-in vs pan-right).
		expect(firstItem.keyframes?.cropLeft?.values).not.toEqual(
			secondItem.keyframes?.cropLeft?.values
		);
		const midResolved = resolveKeyframedItemAt(
			firstItem,
			firstItem.from + Math.floor(firstItem.durationInFrames / 2)
		);
		expect(midResolved.crop?.refit).toBe(true);

		// Entire 60-photo slideshow + backdrops + music undoes in ONE step.
		commandHistory.undo();
		expect(timelineStore.items).toHaveLength(0);
		expect(transitionsStore.list).toHaveLength(0);
	});
});
