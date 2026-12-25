import { BufferTarget, Mp4OutputFormat, Output, VideoSample, VideoSampleSource } from 'mediabunny';
import { mediaPool } from '../media/pool.svelte.ts';
import { TimelineFrameRenderer } from '../media/render-export.ts';
import { createBlankProject } from '../project/defaults.ts';
import { analyzeActivity } from './activity-analysis-client.ts';
import { it, expect, afterEach } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { CanvasStackCompositor } from '../media/canvas-stack-compositor.ts';
import { demoFrame } from './demo-frame.ts';
import { renderShapeItemRaster } from '../shapes/render.ts';
import { cursorDefaults } from './cursor-timeline.ts';
import type { TimelineItem } from '../project/types.ts';
import FocusSection from '../components/inspector/focus-section.svelte';
import CursorSection from '../components/inspector/cursor-section.svelte';
import TargetOverlay from '../components/demo/target-overlay.svelte';
import ActivityReviewSheet from '../components/demo/activity-review-sheet.svelte';
import { demoSession, cancelActivity } from './session.svelte.ts';
import { editorCommands } from '../commands/registry.ts';
import { demoCommands } from '../commands/demo-commands.ts';
import { editorSelection } from '../editor-selection.svelte.ts';
import { timelineStore } from '../timeline/stores/timeline-store.svelte.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
import { commandHistory } from '../timeline/commands/command-store.svelte.ts';
import { createDefaultTracks } from '../project/defaults.ts';
import { m } from '#lib/paraglide/messages.js';
import '../../../routes/layout.css';
const item: TimelineItem = {
	id: 'screen',
	type: 'video',
	trackId: 'video',
	from: 0,
	durationInFrames: 120,
	sourceWidth: 200,
	sourceHeight: 100,
	label: 'Recording',
	demo: {
		role: 'screen',
		focus: [{ id: 'one', start: 0, end: 2, target: { x: 1, y: 0.5 }, zoom: 2, motion: 'instant' }],
		cursor: { ...cursorDefaults, points: [{ id: 'test', x: 0.75, y: 0.5, time: 0 }] }
	}
};
afterEach(() => {
	demoSession.target = null;
	editorSelection.focusId = null;
	cancelActivity();
	document.documentElement.classList.remove('dark');
});
it('samples the same viewport and hotspot in browser and offscreen canvases', () => {
	const source = new OffscreenCanvas(200, 100),
		ctx = source.getContext('2d')!;
	ctx.fillStyle = 'red';
	ctx.fillRect(0, 0, 100, 100);
	ctx.fillStyle = 'blue';
	ctx.fillRect(100, 0, 100, 100);
	function paint(canvas: HTMLCanvasElement | OffscreenCanvas) {
		const compositor = new CanvasStackCompositor(canvas, false);
		compositor.beginFrame(200, 100, null);
		const layer = demoFrame(item, { width: 200, height: 100, fps: 30, frame: 15, items: [item] });
		compositor.compositeLayer({ source, width: 200, height: 100 }, layer, 1, 0.5);
		const result = canvas.getContext('2d')!.getImageData(0, 0, 200, 100).data;
		compositor.dispose();
		return result;
	}
	const pixels = paint(document.createElement('canvas'));
	const exported = paint(new OffscreenCanvas(200, 100));
	// Browser and offscreen interpolation can round the fractional source edge differently.
	expect(pixels.every((v, i) => Math.abs(v - exported[i]) <= (i % 800 < 4 ? 2 : 0))).toBe(true);
	expect([...pixels.slice(40, 44)]).toEqual([0, 0, 255, 255]);
	expect(
		pixels.slice(4 * (50 * 200 + 100), 4 * (50 * 200 + 104)).some((v, i) => i % 4 === 0 && v > 0)
	).toBe(true);
});
it('keeps content underneath the spotlight cutout intact', () => {
	const canvas = new OffscreenCanvas(200, 100),
		ctx = canvas.getContext('2d')!;
	renderShapeItemRaster(ctx, { ...item, type: 'shape', shapeType: 'spotlight' }, 200, 100);
	expect(ctx.getImageData(100, 50, 1, 1).data[3]).toBe(0);
	expect(ctx.getImageData(5, 5, 1, 1).data[3]).toBeGreaterThan(100);
});
it.each([320, 390, 1100])('opens placement from a narrow inspector at %i px', async (width) => {
	await page.viewport(width, 820);
	document.documentElement.classList.toggle('dark', width === 390);
	const container = document.createElement('div');
	container.style.width = 'min(100%,320px)';
	container.className = 'video-editor-theme';
	container.dataset.density = 'editor';
	document.body.append(container);
	try {
		await render(FocusSection, { props: { item, defaultOpen: true }, target: container });
		await render(CursorSection, { props: { item, defaultOpen: true }, target: container });
		const button = page.getByRole('button', { name: m.demo_add() });
		await expect.element(button).toBeVisible();
		await page.screenshot({
			path: '__screenshots__/demo/before-' + width + '.png',
			element: container
		});
		await button.click();
		expect(demoSession.target).toEqual({ itemId: item.id, kind: 'focus' });
		expect(container.scrollWidth).toBeLessThanOrEqual(container.clientWidth);
		await page.screenshot({
			path: '__screenshots__/demo/after-' + width + '.png',
			element: container
		});
	} finally {
		container.remove();
	}
});

async function recording() {
	const target = new BufferTarget(),
		output = new Output({ format: new Mp4OutputFormat(), target });
	const source = new VideoSampleSource({ codec: 'avc', bitrate: 1000000 });
	output.addVideoTrack(source, { frameRate: 6 });
	await output.start();
	const canvas = new OffscreenCanvas(192, 96),
		ctx = canvas.getContext('2d')!;
	ctx.fillStyle = 'white';
	ctx.fillRect(0, 0, 192, 96);
	for (let i = 0; i < 18; i++) {
		if (i === 5) {
			ctx.fillStyle = 'black';
			ctx.fillRect(80, 24, 32, 40);
		}
		const sample = new VideoSample(canvas, { timestamp: i / 6, duration: 1 / 6 });
		await source.add(sample);
		sample.close();
	}
	source.close();
	await output.finalize();
	return new Blob([target.buffer!], { type: 'video/mp4' });
}
it('analyzes a local MP4, reports progress and cancels worker decoding', async () => {
	const request = { blob: await recording(), start: 0, end: 3 };
	const abort = new AbortController();
	let progress = 0;
	const results = await analyzeActivity(request, abort.signal, (n) => (progress = n));
	expect(progress).toBe(1);
	expect(results).toHaveLength(1);
	expect(results[0].region.x).toBeCloseTo(80 / 192, 1);
	const pending = analyzeActivity(request, abort.signal, () => {});
	abort.abort();
	await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it('renders an exported focus zoom from the source after a nonsequential seek', async () => {
	const blob = await recording(),
		url = URL.createObjectURL(blob);
	mediaPool.upsert(
		{
			id: 'demo-recording',
			storageType: 'cloud',
			remoteUrl: url,
			fileName: 'demo.mp4',
			fileSize: blob.size,
			mimeType: blob.type,
			duration: 3,
			width: 192,
			height: 96,
			fps: 6,
			codec: 'avc',
			bitrate: 1000000,
			tags: []
		},
		'ready'
	);
	const project = createBlankProject();
	project.metadata = { width: 96, height: 48, fps: 6 };
	project.timeline!.items = [
		{
			...item,
			sourceWidth: 192,
			sourceHeight: 96,
			sourceFps: 6,
			sourceEnd: 18,
			durationInFrames: 18,
			trackId: 'track-video-main',
			mediaId: 'demo-recording',
			demo: {
				role: 'screen',
				focus: [
					{ id: 'one', start: 1, end: 2, target: { x: 0.5, y: 0.5 }, zoom: 3, motion: 'instant' }
				]
			}
		}
	];
	const renderer = new TimelineFrameRenderer(project);
	try {
		const red = async (frame: number) =>
			(await renderer.render(frame)).getContext('2d')!.getImageData(30, 24, 1, 1).data[0]!;
		expect(await red(14)).toBeGreaterThan(240);
		expect(await red(8)).toBeLessThan(12);
		expect(await red(0)).toBeGreaterThan(240);
	} finally {
		renderer.dispose();
		mediaPool.clear();
		URL.revokeObjectURL(url);
	}
});

it('supports canvas target drag-to-region, Escape cancel, retargeting and activity review defaults', async () => {
	editorCommands.register(demoCommands);
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	sequenceStore.load(
		{
			tracks: createDefaultTracks(),
			items: [
				{
					id: 'demo-screen',
					trackId: 'track-video-main',
					type: 'video',
					from: 0,
					durationInFrames: 180,
					sourceStart: 0,
					sourceEnd: 180,
					sourceFps: 30,
					sourceWidth: 1920,
					sourceHeight: 1080,
					label: 'Screen'
				}
			]
		},
		{ width: 1920, height: 1080, fps: 30 }
	);
	const host = document.createElement('div');
	host.style.position = 'relative';
	host.style.width = '400px';
	host.style.height = '225px';
	document.body.append(host);
	try {
		demoSession.target = { itemId: 'demo-screen', kind: 'focus' };
		const mounted = await render(TargetOverlay, {
			props: { item: timelineStore.items[0], width: 1920, height: 1080, frame: 0 },
			target: host
		});
		const overlay = host.querySelector('button')!;
		const rect = overlay.getBoundingClientRect();
		// Escape cancels without adding a focus zoom.
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		expect(demoSession.target).toBeNull();
		expect(timelineStore.items[0].demo).toBeUndefined();

		// Dragging a region adds a focus zoom with derived zoom > 2x.
		demoSession.target = { itemId: 'demo-screen', kind: 'focus' };
		overlay.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 1,
				button: 0,
				clientX: rect.left + 80,
				clientY: rect.top + 45,
				bubbles: true
			})
		);
		overlay.dispatchEvent(
			new PointerEvent('pointermove', {
				pointerId: 1,
				button: 0,
				clientX: rect.left + 200,
				clientY: rect.top + 112.5,
				bubbles: true
			})
		);
		overlay.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 1,
				button: 0,
				clientX: rect.left + 200,
				clientY: rect.top + 112.5,
				bubbles: true
			})
		);
		await expect
			.poll(() =>
				timelineStore.items[0].demo?.role === 'screen'
					? (timelineStore.items[0].demo.focus?.length ?? 0)
					: 0
			)
			.toBe(1);
		const created =
			timelineStore.items[0].demo?.role === 'screen'
				? timelineStore.items[0].demo.focus?.[0]
				: undefined;
		expect(created).toBeDefined();
		expect(created!.zoom).toBeGreaterThan(2.1);
		expect(editorSelection.focusId).toBe(created!.id);

		// Retargeting updates the existing zoom rather than adding a duplicate.
		demoSession.target = { itemId: 'demo-screen', kind: 'focus', focusId: created!.id };
		overlay.dispatchEvent(
			new PointerEvent('pointerdown', {
				pointerId: 2,
				button: 0,
				clientX: rect.left + 320,
				clientY: rect.top + 180,
				bubbles: true
			})
		);
		overlay.dispatchEvent(
			new PointerEvent('pointerup', {
				pointerId: 2,
				button: 0,
				clientX: rect.left + 320,
				clientY: rect.top + 180,
				bubbles: true
			})
		);
		await expect
			.poll(() =>
				timelineStore.items[0].demo?.role === 'screen'
					? timelineStore.items[0].demo.focus?.[0]?.target.x
					: 0
			)
			.toBeGreaterThan(0.75);
		expect(
			timelineStore.items[0].demo?.role === 'screen' ? timelineStore.items[0].demo.focus?.length : 0
		).toBe(1);

		await mounted.unmount();

		// ActivityReviewSheet selects high-confidence suggestions by default when mixed.
		demoSession.analysis = {
			itemId: 'demo-screen',
			key: 'job-1',
			progress: 1,
			status: 'complete',
			suggestions: [
				{
					id: 'high-1',
					start: 2.5,
					end: 4,
					region: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
					confidence: 'high',
					reason: 'persistent'
				},
				{
					id: 'med-1',
					start: 4.5,
					end: 5.8,
					region: { x: 0.6, y: 0.5, width: 0.2, height: 0.2 },
					confidence: 'medium',
					reason: 'cluster'
				}
			]
		};
		demoSession.review = true;
		const sheet = await render(ActivityReviewSheet, { target: host });
		await expect.element(page.getByText(m.demo_high())).toBeVisible();
		const checkboxes = Array.from(document.querySelectorAll('[role="checkbox"]'));
		expect(checkboxes).toHaveLength(2);
		expect(checkboxes[0]?.getAttribute('aria-checked')).toBe('true');
		expect(checkboxes[1]?.getAttribute('aria-checked')).toBe('false');
		await sheet.unmount();
	} finally {
		host.remove();
		sequenceStore.reset();
		timelineStore.__resetForTesting();
		commandHistory.clearHistory();
	}
});
