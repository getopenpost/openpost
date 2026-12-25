import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { flushSync, mount, unmount } from 'svelte';
import '../../../routes/layout.css';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { TimelineTrack } from '../project/types';
import { editorCommands } from '../commands/registry';
import { layoutCommands } from '../commands/layout-commands';
import { mediaPool } from '../media/pool.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import BentoLayoutDialog from './bento-layout-dialog.svelte';
import PhotoSlideshowDialog from './photo-slideshow-dialog.svelte';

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
	return {
		storageType: 'workspace',
		fileName: `${overrides.id}.${isImage ? 'jpg' : 'mp4'}`,
		fileSize: 1000,
		mimeType: isImage ? 'image/jpeg' : 'video/mp4',
		duration: isImage ? 0 : 8,
		width: 1920,
		height: 1080,
		fps: isImage ? 0 : 30,
		codec: isImage ? '' : 'h264',
		bitrate: 1000,
		hasAudio: !isImage,
		tags: [isImage ? 'image' : 'video'],
		...overrides
	};
}

/** A still with a person-like shape, so framing has something to show. */
function posterUrl(width: number, height: number): string {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#6b8fa3';
	context.fillRect(0, 0, width, height);
	context.fillStyle = '#f2d3b3';
	context.beginPath();
	context.arc(width * 0.35, height * 0.35, Math.min(width, height) * 0.18, 0, Math.PI * 2);
	context.fill();
	return canvas.toDataURL('image/png');
}

function makeCloudClip(
	overrides: Partial<MediaMetadata> & { id: string; width: number; height: number }
): MediaMetadata {
	return makeMedia({
		storageType: 'cloud',
		remoteThumbnailUrl: posterUrl(overrides.width / 6, overrides.height / 6),
		...overrides
	});
}

describe('BentoLayoutDialog and PhotoSlideshowDialog UI', () => {
	let host: HTMLDivElement;
	let unregister: () => void;

	beforeEach(() => {
		commandHistory.clearHistory();
		mediaPool.clear();
		const tracks = [makeTrack('v1', 'video', 0), makeTrack('a1', 'audio', 1)];
		sequenceStore.load(
			{ tracks, items: [], transitions: [], markers: [] },
			{ width: 1920, height: 1080, fps: 30 }
		);
		timelineStore._setTracks(tracks);
		timelineStore._setItems([]);
		timelineStore._setCurrentFrame(0);
		unregister = editorCommands.register(layoutCommands);
		host = document.createElement('div');
		document.body.appendChild(host);
	});

	afterEach(() => {
		unregister();
		host.remove();
	});

	it('renders layout preset pictures, supports keyboard focus pan, and places media in one step', async () => {
		mediaPool.upsert(
			makeMedia({ id: 'm1', fileName: 'clip-a.mp4', width: 1080, height: 1920, duration: 5 }),
			'ready'
		);
		mediaPool.upsert(
			makeCloudClip({ id: 'm2', fileName: 'clip-b.mp4', width: 1920, height: 1080, duration: 9 }),
			'ready'
		);

		let appliedIds: string[] = [];
		const instance = mount(BentoLayoutDialog, {
			target: host,
			props: {
				open: true,
				mediaIds: ['m1', 'm2'],
				canvasWidth: 1920,
				canvasHeight: 1080,
				onapplied: (ids: string[]) => {
					appliedIds = ids;
				}
			}
		});
		flushSync();

		// Visual layout preset thumbnails are rendered as SVGs inside buttons.
		const presetButtons = document.querySelectorAll('[role="dialog"] button svg');
		expect(presetButtons.length).toBeGreaterThanOrEqual(8);

		// Keyboard ArrowLeft shifts focus on the wide cropped preview cell.
		const previewCell = document.querySelector<HTMLButtonElement>(
			'[data-editor-protected="bento-layout-preview"] button[aria-label*="clip-b.mp4"]'
		);
		expect(previewCell).not.toBeNull();
		await vi.waitFor(() => expect(previewCell!.querySelector('img')).not.toBeNull());
		const picture = previewCell!.querySelector('img')!;
		expect(picture.style.objectPosition).toBe('50% 50%');
		previewCell!.dispatchEvent(
			new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true })
		);
		flushSync();
		// The arrow moves the picture, as dragging does, so more of its right side shows.
		expect(Number.parseFloat(picture.style.objectPosition)).toBeGreaterThan(50);

		// Click Apply layout button.
		const applyButton = [
			...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
		].find((btn) => btn.textContent?.includes('Apply layout'));
		expect(applyButton).not.toBeUndefined();
		expect(applyButton!.disabled).toBe(false);
		applyButton!.click();
		await vi.waitFor(() => {
			flushSync();
			expect(appliedIds).toHaveLength(2);
		});
		expect(timelineStore.items).toHaveLength(2);
		// Shortest duration (5s * 30fps = 150 frames), one clip keeps sound and the other is muted.
		expect(timelineStore.items[0]!.durationInFrames).toBe(150);
		expect(timelineStore.items[1]!.durationInFrames).toBe(150);
		const volumes = timelineStore.items.map((item) => item.volume);
		expect(volumes).toContain(1);
		expect(volumes).toContain(0);

		unmount(instance);
	});

	it('places photos as a slideshow from PhotoSlideshowDialog with portrait pairing enabled by default', async () => {
		mediaPool.upsert(
			makeMedia({ id: 'p1', fileName: 'p1.jpg', width: 1080, height: 1620, tags: ['image'] }),
			'ready'
		);
		mediaPool.upsert(
			makeMedia({ id: 'p2', fileName: 'p2.jpg', width: 1080, height: 1620, tags: ['image'] }),
			'ready'
		);
		mediaPool.upsert(
			makeMedia({ id: 'p3', fileName: 'p3.jpg', width: 1920, height: 1080, tags: ['image'] }),
			'ready'
		);

		let appliedIds: string[] = [];
		const instance = mount(PhotoSlideshowDialog, {
			target: host,
			props: {
				open: true,
				mediaIds: ['p1', 'p2', 'p3'],
				onapplied: (ids: string[]) => {
					appliedIds = ids;
				}
			}
		});
		flushSync();

		// Summary shows 2 slides (p1+p2 paired + p3) = 8.0 s total.
		expect(document.body.textContent).toContain('2 slides');

		const applyButton = [
			...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
		].find((btn) => btn.textContent?.includes('Add slideshow'));
		expect(applyButton).not.toBeUndefined();
		applyButton!.click();
		await vi.waitFor(() => {
			flushSync();
			expect(appliedIds).toHaveLength(3);
		});
		expect(timelineStore.items).toHaveLength(3);
		unmount(instance);
	});

	it('offers Fill the sides (blur, colour, second clip) for one vertical clip on a wide canvas', async () => {
		mediaPool.upsert(
			makeMedia({ id: 'v-only', fileName: 'phone.mp4', width: 1080, height: 1920, duration: 4 }),
			'ready'
		);

		let appliedIds: string[] = [];
		const instance = mount(BentoLayoutDialog, {
			target: host,
			props: {
				open: true,
				mediaIds: ['v-only'],
				canvasWidth: 1920,
				canvasHeight: 1080,
				onapplied: (ids: string[]) => {
					appliedIds = ids;
				}
			}
		});
		flushSync();

		expect(document.body.textContent).toContain('Fill the sides');
		expect(document.body.textContent).toContain('Blurred copy');
		expect(document.body.textContent).toContain('Plain colour');
		expect(document.body.textContent).toContain('Second clip');

		const applyButton = [
			...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
		].find((btn) => btn.textContent?.includes('Apply layout'));
		applyButton!.click();
		await vi.waitFor(() => {
			flushSync();
			expect(appliedIds).toHaveLength(2);
		});
		expect(timelineStore.items.some((i) => i.effects?.[0]?.effectId === 'gpu-gaussian-blur')).toBe(
			true
		);
		unmount(instance);
	});

	it.each([
		{ width: 1280, height: 800, dark: true, name: 'desktop-dark' },
		{ width: 320, height: 640, dark: false, name: 'phone-light' }
	])('renders cleanly without horizontal overflow at $width x $height ($name)', async (view) => {
		await page.viewport(view.width, view.height);
		document.documentElement.classList.toggle('dark', view.dark);
		mediaPool.upsert(
			makeCloudClip({ id: 'm1', fileName: 'phone.mp4', width: 1080, height: 1920, duration: 5 }),
			'ready'
		);
		mediaPool.upsert(
			makeCloudClip({ id: 'm2', fileName: 'screen.mp4', width: 1920, height: 1080, duration: 9 }),
			'ready'
		);
		const instance = mount(BentoLayoutDialog, {
			target: host,
			props: {
				open: true,
				mediaIds: ['m1', 'm2'],
				canvasWidth: 1920,
				canvasHeight: 1080
			}
		});
		flushSync();
		await vi.waitFor(() =>
			expect(document.querySelectorAll('[role="dialog"] button img')).toHaveLength(2)
		);
		const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
		expect(dialog).not.toBeNull();
		const rect = dialog!.getBoundingClientRect();
		expect(rect.width).toBeLessThanOrEqual(view.width);
		expect(dialog!.scrollWidth).toBeLessThanOrEqual(dialog!.clientWidth + 2);
		unmount(instance);
		document.documentElement.classList.remove('dark');
	});
});
