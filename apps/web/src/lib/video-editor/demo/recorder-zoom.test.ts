import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveEditorShortcuts } from '@openpost/editor-shared/settings';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { createCapturedVideoProjectDocumentFromAssets } from '@openpost/video-project';
import { demoCommands } from '../commands/demo-commands.ts';
import { multicamCommands } from '../commands/multicam-commands.ts';
import { editorCommands, EditorCommandRegistry } from '../commands/registry.ts';
import { agentCommandEntries } from '#lib/editor-agent/command-catalog.ts';
import { createBlankProject, createDefaultTracks } from '../project/defaults.ts';
import type { PointerTrack, TimelineItem } from '../project/types.ts';
import { sequenceStore } from '../sequences/sequence-store.svelte.ts';
import { commandHistory } from '../timeline/commands/command-store.svelte.ts';
import { addMarker } from '../timeline/actions/items.ts';
import { timelineStore } from '../timeline/stores/timeline-store.svelte.ts';
import { insertRecordingArtifacts } from '../recorder/insert-recording.ts';
import {
	configurePageCaptureHandle,
	detectPointerCaptureCapability,
	startPointerCapture,
	type CaptureHandleStream,
	type KeyEventLike,
	type PointerCaptureWindow,
	type PointerEventLike
} from '../recorder/pointer-capture.ts';
import { cursorAt } from './cursor-timeline.ts';
import { cutsBySpeaker, LEVEL_STEP_SECONDS } from '../multicam/auto-switch.ts';
import { buildAutoClusters, generateClickAutoZooms, generateScreenAutoZooms } from './auto-zoom.ts';
import {
	AudioReadFailureError,
	collectAudibleClipsForRange,
	isMusicRoleTrack,
	measureClipCombinedAudioLevels
} from './clip-analysis.ts';
import { mediaPool } from '../media/pool.svelte.ts';
import { findDeadTimeIntervals, formatSpeedSign } from './dead-time.ts';
import { geometry, viewport } from './focus-geometry.ts';
import { focusAt } from './focus-timeline.ts';
import { analyzeScreenFrames, type DetectedScreenEvent } from './screen-activity.ts';
import type { ActivityFrame } from './activity-detector.ts';

const registry = new EditorCommandRegistry(() => resolveEditorShortcuts({}));
registry.register(demoCommands);

function resetStores() {
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
}

beforeEach(() => {
	resetStores();
	const project = createBlankProject();
	sequenceStore.load(project.timeline!, { width: 1920, height: 1080, fps: 30 });
});

afterEach(resetStores);

/**
 * Draws a synthetic screen recording (RGBA frames) with a moving arrow pointer,
 * known clicks (click ring + button state / dropdown / input focus / navigation),
 * typing characters, blinking caret, corner webcam, and scrolling list.
 */
function buildSyntheticScreenRecording() {
	const width = 240;
	const height = 135;
	const fps = 10;
	const totalSeconds = 22;
	const totalFrames = totalSeconds * fps;

	interface GroundTruthClick {
		id: string;
		time: number;
		x: number;
		y: number;
		kind: 'button' | 'close-button' | 'menu' | 'input' | 'navigate';
	}

	const groundTruthClicks: GroundTruthClick[] = [
		{ id: 'c1', time: 2.0, x: 0.2, y: 0.25, kind: 'button' },
		{ id: 'c2', time: 3.2, x: 0.26, y: 0.28, kind: 'close-button' },
		{ id: 'c3', time: 7.5, x: 0.78, y: 0.28, kind: 'menu' },
		{ id: 'c4', time: 12.0, x: 0.42, y: 0.64, kind: 'input' },
		{ id: 'c5', time: 18.5, x: 0.88, y: 0.82, kind: 'navigate' }
	];

	const pointerPathAt = (t: number) => {
		const lerp = (a: number, b: number, u: number) => a + (b - a) * Math.max(0, Math.min(1, u));
		if (t < 1.0) return { x: 0.5, y: 0.5 };
		if (t < 1.8) return { x: lerp(0.5, 0.2, (t - 1.0) / 0.8), y: lerp(0.5, 0.25, (t - 1.0) / 0.8) };
		if (t < 2.6) return { x: 0.2, y: 0.25 };
		if (t < 3.0)
			return { x: lerp(0.2, 0.26, (t - 2.6) / 0.4), y: lerp(0.25, 0.28, (t - 2.6) / 0.4) };
		if (t < 4.5) return { x: 0.26, y: 0.28 };
		// Idle move and park without clicking (t = 4.5..5.0 -> parked at 0.50, 0.15 until 6.4).
		if (t < 5.0)
			return { x: lerp(0.26, 0.5, (t - 4.5) / 0.5), y: lerp(0.28, 0.15, (t - 4.5) / 0.5) };
		if (t < 6.4) return { x: 0.5, y: 0.15 };
		if (t < 7.3)
			return { x: lerp(0.5, 0.78, (t - 6.4) / 0.9), y: lerp(0.15, 0.28, (t - 6.4) / 0.9) };
		if (t < 10.2) return { x: 0.78, y: 0.28 };
		if (t < 11.7)
			return { x: lerp(0.78, 0.42, (t - 10.2) / 1.5), y: lerp(0.28, 0.64, (t - 10.2) / 1.5) };
		if (t < 16.5) return { x: 0.42, y: 0.64 };
		if (t < 18.2)
			return { x: lerp(0.42, 0.88, (t - 16.5) / 1.7), y: lerp(0.64, 0.82, (t - 16.5) / 1.7) };
		return { x: 0.88, y: 0.82 };
	};

	const fillRect = (
		buf: Uint8Array,
		rx: number,
		ry: number,
		rw: number,
		rh: number,
		r: number,
		g: number,
		b: number
	) => {
		const x0 = Math.max(0, Math.round(rx));
		const y0 = Math.max(0, Math.round(ry));
		const x1 = Math.min(width, Math.round(rx + rw));
		const y1 = Math.min(height, Math.round(ry + rh));
		for (let y = y0; y < y1; y++) {
			for (let x = x0; x < x1; x++) {
				const idx = (y * width + x) * 4;
				buf[idx] = r;
				buf[idx + 1] = g;
				buf[idx + 2] = b;
				buf[idx + 3] = 255;
			}
		}
	};

	const drawArrow = (buf: Uint8Array, cx: number, cy: number) => {
		const x0 = Math.round(cx * width);
		const y0 = Math.round(cy * height);
		for (let dy = 0; dy < 7; dy++) {
			for (let dx = 0; dx <= Math.min(5, dy); dx++) {
				const px = x0 + dx;
				const py = y0 + dy;
				if (px < 0 || px >= width || py < 0 || py >= height) continue;
				const idx = (py * width + px) * 4;
				const border = dx === 0 || dx === Math.min(5, dy) || dy === 6;
				buf[idx] = border ? 15 : 250;
				buf[idx + 1] = border ? 15 : 250;
				buf[idx + 2] = border ? 15 : 250;
				buf[idx + 3] = 255;
			}
		}
	};

	const frames: ActivityFrame[] = [];
	for (let f = 0; f < totalFrames; f++) {
		const t = f / fps;
		const data = new Uint8Array(width * height * 4);
		// Base canvas: changes page background at t >= 18.6 (navigation click 5).
		const navigated = t >= 18.6;
		const bgR = navigated ? 228 : 244;
		const bgG = navigated ? 236 : 245;
		const bgB = navigated ? 250 : 248;
		fillRect(data, 0, 0, width, height, bgR, bgG, bgB);

		// Scrolling textured pane between t = 5.0..5.8 (distractor: must NOT trigger zoom).
		const scrollOffset = t >= 5.0 && t <= 5.8 ? Math.round((t - 5.0) * 30) : 0;
		for (let y = 14; y < 92; y++) {
			for (let x = 84; x < 168; x++) {
				const v = ((x * 53 + (y + scrollOffset) * 29) % 180) + 50;
				const idx = (y * width + x) * 4;
				data[idx] = v;
				data[idx + 1] = v;
				data[idx + 2] = v;
				data[idx + 3] = 255;
			}
		}

		// Corner webcam distractor (bottom-left corner changing every frame).
		const camShade = 80 + ((f * 37) % 120);
		fillRect(data, 2, height - 16, 16, 14, camShade, 60, 200 - camShade);

		// Blinking text caret distractor before click 4 (t = 0..10s).
		if (t < 10 && f % 4 < 2) {
			fillRect(data, 100, 82, 1, 10, 20, 20, 20);
		}

		// Click 1 button (0.20, 0.25): toggles color at t >= 2.0.
		fillRect(
			data,
			0.2 * width - 8,
			0.25 * height - 5,
			16,
			10,
			t >= 2.0 ? 220 : 120,
			t >= 2.0 ? 70 : 125,
			t >= 2.0 ? 50 : 135
		);

		// Click 2 nearby button (0.26, 0.28): toggles color at t >= 3.2.
		fillRect(
			data,
			0.26 * width - 7,
			0.28 * height - 4,
			14,
			8,
			t >= 3.2 ? 40 : 130,
			t >= 3.2 ? 170 : 130,
			t >= 3.2 ? 90 : 140
		);

		// Click 3 dropdown menu (0.78, 0.28): opens persistent menu at t >= 7.5.
		if (t >= 7.5 && !navigated) {
			fillRect(data, 0.72 * width, 0.26 * height, 34, 28, 30, 41, 59);
		}

		// Click 4 input box (0.42, 0.64) + typing characters from t = 12.5..15.0.
		if (!navigated) {
			fillRect(
				data,
				0.36 * width,
				0.6 * height,
				76,
				14,
				t >= 12.0 ? 255 : 230,
				t >= 12.0 ? 255 : 232,
				t >= 12.0 ? 255 : 236
			);
			if (t >= 12.0) {
				// Active focus border on click 4.
				fillRect(data, 0.36 * width, 0.6 * height, 76, 2, 37, 99, 235);
				fillRect(data, 0.36 * width, 0.6 * height + 12, 76, 2, 37, 99, 235);
			}
			if (t >= 12.5) {
				const chars = Math.min(12, Math.floor((t - 12.5) / 0.2) + 1);
				for (let c = 0; c < chars; c++) {
					fillRect(data, 0.38 * width + c * 5, 0.63 * height, 3, 6, 20, 20, 30);
				}
			}
		}

		// Transient click ring flash for 2 frames on every click.
		for (const click of groundTruthClicks) {
			if (t >= click.time && t < click.time + 0.2) {
				fillRect(data, click.x * width - 5, click.y * height - 5, 10, 10, 249, 115, 22);
			}
		}

		const pointer = pointerPathAt(t);
		drawArrow(data, pointer.x, pointer.y);
		frames.push({ width, height, data, time: t });
	}

	return { frames, groundTruthClicks, pointerPathAt, width, height, fps, totalSeconds };
}

describe('synthetic screen recording visual click, typing and pointer-safety proof', () => {
	it('finds all 5 known clicks with 0 missed and 0 invented, joins close clicks, stays still while typing, and never cuts off the pointer', () => {
		const { frames, groundTruthClicks, pointerPathAt, width, height, fps, totalSeconds } =
			buildSyntheticScreenRecording();

		const analysis = analyzeScreenFrames(frames, fps);
		const clickEvents = analysis.events.filter((e) => e.kind === 'click' || e.kind === 'change');
		const typingEvents = analysis.events.filter((e) => e.kind === 'typing');

		expect(typingEvents.length).toBeGreaterThanOrEqual(1);

		const matchedTruth = new Set<string>();
		const matchedDetected = new Set<string>();
		for (const truth of groundTruthClicks) {
			const match = clickEvents.find(
				(ev) =>
					!matchedDetected.has(ev.id) &&
					Math.abs(ev.time - truth.time) <= 0.65 &&
					Math.hypot(ev.target.x - truth.x, ev.target.y - truth.y) <= 0.14
			);
			if (match) {
				matchedTruth.add(truth.id);
				matchedDetected.add(match.id);
			}
		}

		const found = matchedTruth.size;
		const missed = groundTruthClicks.length - found;
		const invented = clickEvents.filter((ev) => !matchedDetected.has(ev.id)).length;

		expect({ found, missed, invented }).toEqual({ found: 5, missed: 0, invented: 0 });

		// Convert detected events into ordinary FocusZoom keyframes.
		const zooms = generateScreenAutoZooms(
			analysis.events,
			analysis.pointerSamples,
			0,
			totalSeconds,
			[],
			{
				zoom: 2,
				motion: 'smooth'
			}
		);
		expect(zooms.length).toBeGreaterThanOrEqual(3);
		expect(zooms.every((z) => z.motion === 'smooth')).toBe(true);

		// Close clicks 1 (2.0s) and 2 (3.2s) joined into ONE zoom without zooming out between them.
		const coveringC1 = zooms.find((z) => z.start <= 2.0 && z.end >= 2.0);
		const coveringC2 = zooms.find((z) => z.start <= 3.2 && z.end >= 3.2);
		expect(coveringC1).toBeDefined();
		expect(coveringC1?.id).toBe(coveringC2?.id);

		// Verify focus evaluation: never cuts off the pointer during any zoom, and stays still while typing.
		const item: TimelineItem = {
			id: 'screen-1',
			trackId: 'track-video-main',
			type: 'video',
			from: 0,
			durationInFrames: totalSeconds * 30,
			sourceStart: 0,
			sourceEnd: totalSeconds * 30,
			sourceFps: 30,
			sourceWidth: width,
			sourceHeight: height,
			label: 'Synthetic Screen',
			demo: { role: 'screen', focus: zooms }
		};
		const g = geometry(item, 1920, 1080);

		for (const z of zooms) {
			for (let t = z.start + 0.1; t <= z.end - 0.1; t += 0.1) {
				const pose = focusAt(item, 30, t, g);
				const view = viewport(g, pose.amount, pose.center);
				const ptr = pointerPathAt(t);
				// Every pointer position during the zoom stays inside the zoomed viewport window.
				expect(ptr.x).toBeGreaterThanOrEqual(view.window.x - 0.01);
				expect(ptr.x).toBeLessThanOrEqual(view.window.x + view.window.width + 0.01);
				expect(ptr.y).toBeGreaterThanOrEqual(view.window.y - 0.01);
				expect(ptr.y).toBeLessThanOrEqual(view.window.y + view.window.height + 0.01);
			}
		}

		// During typing (13.3s..14.8s), the zoomed viewport stays completely still.
		const typingPoseStart = focusAt(item, 30, 13.3, g);
		expect(typingPoseStart.amount).toBeGreaterThan(1.1);
		for (let t = 13.5; t <= 14.8; t += 0.1) {
			const pose = focusAt(item, 30, t, g);
			expect(Math.abs(pose.center.x - typingPoseStart.center.x)).toBeLessThan(0.005);
			expect(Math.abs(pose.center.y - typingPoseStart.center.y)).toBeLessThan(0.005);
			expect(Math.abs(pose.amount - typingPoseStart.amount)).toBeLessThan(0.005);
		}
	});

	it('joins close clicks that are far apart in space back-to-back without cutting off either target', () => {
		const events: DetectedScreenEvent[] = [
			{
				id: '0',
				kind: 'click',
				time: 1.0,
				start: 0.7,
				end: 2.2,
				target: { x: 0.12, y: 0.2 },
				region: { x: 0.08, y: 0.16, width: 0.08, height: 0.08 },
				confidence: 'high',
				still: false
			},
			{
				id: '1',
				kind: 'click',
				time: 2.3,
				start: 2.0,
				end: 3.5,
				target: { x: 0.88, y: 0.82 },
				region: { x: 0.84, y: 0.78, width: 0.08, height: 0.08 },
				confidence: 'high',
				still: false
			}
		];
		const zooms = generateScreenAutoZooms(events, [], 0, 6, [], { zoom: 2, motion: 'smooth' });
		expect(zooms).toHaveLength(2);
		// Joined back-to-back with no gap so focus-timeline pans smoothly without zooming out.
		expect(zooms[0]!.end).toBeCloseTo(zooms[1]!.start, 4);
		expect(zooms[0]!.target.x).toBeLessThan(0.2);
		expect(zooms[1]!.target.x).toBeGreaterThan(0.8);
	});

	it('stays on a click when a panel opens somewhere else because of it', () => {
		const click: DetectedScreenEvent = {
			id: '0',
			kind: 'click',
			time: 4.4,
			start: 4.1,
			end: 5.6,
			target: { x: 0.89, y: 0.11 },
			region: { x: 0.85, y: 0.07, width: 0.1, height: 0.17 },
			confidence: 'high',
			still: false
		};
		const opened: DetectedScreenEvent = {
			...click,
			id: '1',
			kind: 'change',
			time: 5,
			start: 4.75,
			end: 5.95,
			target: { x: 0.29, y: 0.79 },
			region: { x: 0.22, y: 0.74, width: 0.15, height: 0.09 }
		};
		const zooms = generateScreenAutoZooms([click, opened], [], 0, 10);
		expect(zooms.map((z) => [z.start, z.end])).toEqual([[4.1, 5.6]]);
		expect(zooms[0]!.target.x).toBeGreaterThan(0.8);
	});

	it('zooms on the resting pointer when a click replaces the whole page', () => {
		const area = (id: string, x: number, y: number, width: number): DetectedScreenEvent => ({
			id,
			kind: 'change',
			time: 21.1,
			start: 20.85,
			end: 22.05,
			target: { x: x + width / 2, y },
			region: { x, y, width, height: 0.2 },
			confidence: 'high',
			still: false
		});
		const page = [area('0', 0.2, 0.2, 0.15), area('1', 0.2, 0.65, 0.78)];
		const pointer = [
			{ time: 20.4, x: 0.26, y: 0.8 },
			{ time: 23.1, x: 0.29, y: 0.77 }
		];
		const zooms = generateScreenAutoZooms(page, pointer, 0, 30);
		expect(zooms).toHaveLength(1);
		expect(zooms[0]).toMatchObject({ start: 20.85, end: 22.05, zoom: 2 });
		expect(zooms[0]!.target.x).toBeCloseTo(0.26, 1);
		expect(zooms[0]!.target.y).toBeCloseTo(0.8, 1);
		expect(generateScreenAutoZooms(page, [], 0, 30)).toEqual([]);
	});

	it('detects a pause-then-change modal even when no pointer is visible', () => {
		const width = 160;
		const height = 90;
		const frames: ActivityFrame[] = Array.from({ length: 30 }, (_, f) => {
			const data = new Uint8Array(width * height);
			data.fill(240);
			if (f >= 10) {
				for (let y = 24; y < 56; y++) {
					for (let x = 52; x < 108; x++) data[y * width + x] = 40;
				}
			}
			return { width, height, data, time: f / 10 };
		});
		const res = analyzeScreenFrames(frames, 10);
		expect(res.events).toHaveLength(1);
		expect(res.events[0]!.kind).toBe('change');
		expect(res.events[0]!.target.x).toBeCloseTo(0.5, 1);
		expect(res.events[0]!.target.y).toBeCloseTo(40 / 90, 1);
	});

	it('ignores duplicate video frames and single-frame codec flashes while keeping exact click coordinates on dialog close', () => {
		const width = 480;
		const height = 270;
		const fps = 10;
		const frames: ActivityFrame[] = [];
		const fill = (buf: Uint8Array, x0: number, y0: number, w: number, h: number, v: number) => {
			for (let y = Math.max(0, y0); y < Math.min(height, y0 + h); y++) {
				for (let x = Math.max(0, x0); x < Math.min(width, x0 + w); x++) {
					buf[y * width + x] = v;
				}
			}
		};
		for (let f = 0; f < 50; f++) {
			const data = new Uint8Array(width * height);
			data.fill(24);
			// Open modal box across the center until the Done click at f = 35.
			if (f < 35) fill(data, 120, 52, 240, 152, 48);
			// Single-frame scattered codec pulse at f = 10 that reverts at f = 11.
			if (f === 10) {
				fill(data, 24, 20, 24, 20, 76);
				fill(data, 400, 200, 28, 20, 76);
				fill(data, 200, 220, 28, 20, 76);
			}
			// Pointer moves from (0.20, 0.25) to Done button at (0.68, 0.68), with a duplicate frame at f = 25.
			const moveFrame = f === 25 ? 24 : f;
			const u = Math.max(0, Math.min(1, (moveFrame - 18) / 14));
			const px = Math.round((0.2 + (0.68 - 0.2) * u) * width);
			const py = Math.round((0.25 + (0.68 - 0.25) * u) * height);
			fill(data, px, py, 8, 10, 245);
			frames.push({ width, height, data, time: f / fps });
		}
		const res = analyzeScreenFrames(frames, fps);
		const nonTyping = res.events.filter((e) => e.kind !== 'typing');
		expect(nonTyping).toHaveLength(1);
		expect(nonTyping[0]!.kind).toBe('click');
		expect(nonTyping[0]!.target.x).toBeCloseTo(0.68, 1);
		expect(nonTyping[0]!.target.y).toBeCloseTo(0.68, 1);
	});

	it('keeps auto-follow cursor zooms pointer-safe even at 4x zoom near corners', () => {
		const track: PointerTrack = {
			id: 'corner-track',
			samples: [
				{ time: 0.5, x: 0.03, y: 0.04 },
				{ time: 1.0, x: 0.24, y: 0.22 },
				{ time: 2.0, x: 0.96, y: 0.95 }
			],
			buttons: [
				{ time: 0.5, x: 0.03, y: 0.04, button: 0, down: true },
				{ time: 2.0, x: 0.96, y: 0.95, button: 0, down: true }
			]
		};
		const crop = { x: 0, y: 0, width: 1, height: 1 };
		for (const zoom of [2, 3, 4]) {
			const clusters = buildAutoClusters(track.samples, 0, 3, zoom, crop, 0.25);
			expect(clusters.length).toBeGreaterThan(0);
			const w = 1 / zoom;
			// Every sample's cluster window contains that sample with zero clipping.
			for (const sample of track.samples) {
				const active = clusters.findLast((c) => c.startTime <= sample.time) ?? clusters[0]!;
				const winX = (1 - w) * active.x;
				const winY = (1 - w) * active.y;
				expect(sample.x).toBeGreaterThanOrEqual(winX - 1e-6);
				expect(sample.x).toBeLessThanOrEqual(winX + w + 1e-6);
				expect(sample.y).toBeGreaterThanOrEqual(winY - 1e-6);
				expect(sample.y).toBeLessThanOrEqual(winY + w + 1e-6);
			}
		}
	});
});

describe('Recorder pointer capture -> insert & cloud project -> focus.zoomOnClicks', () => {
	function makeFakeWindow(origin = 'https://app.openpo.st') {
		const pointerListeners = new Map<string, Set<(event: PointerEventLike) => void>>();
		const keyListeners = new Set<(event: KeyEventLike) => void>();
		function addEventListener(
			type: 'pointermove' | 'pointerdown' | 'pointerup',
			fn: (event: PointerEventLike) => void
		): void;
		function addEventListener(type: 'keydown', fn: (event: KeyEventLike) => void): void;
		function addEventListener(
			type: 'pointermove' | 'pointerdown' | 'pointerup' | 'keydown',
			fn: ((event: PointerEventLike) => void) | ((event: KeyEventLike) => void)
		): void {
			if (type === 'keydown') {
				// SAFETY: overloads pair 'keydown' exclusively with KeyEventLike listeners.
				keyListeners.add(fn as (event: KeyEventLike) => void);
				return;
			}
			let set = pointerListeners.get(type);
			if (!set) {
				set = new Set();
				pointerListeners.set(type, set);
			}
			// SAFETY: overloads pair pointer event types exclusively with PointerEventLike listeners.
			set.add(fn as (event: PointerEventLike) => void);
		}
		function removeEventListener(
			type: 'pointermove' | 'pointerdown' | 'pointerup',
			fn: (event: PointerEventLike) => void
		): void;
		function removeEventListener(type: 'keydown', fn: (event: KeyEventLike) => void): void;
		function removeEventListener(
			type: 'pointermove' | 'pointerdown' | 'pointerup' | 'keydown',
			fn: ((event: PointerEventLike) => void) | ((event: KeyEventLike) => void)
		): void {
			if (type === 'keydown') {
				// SAFETY: overloads pair 'keydown' exclusively with KeyEventLike listeners.
				keyListeners.delete(fn as (event: KeyEventLike) => void);
				return;
			}
			// SAFETY: overloads pair pointer event types exclusively with PointerEventLike listeners.
			pointerListeners.get(type)?.delete(fn as (event: PointerEventLike) => void);
		}
		const win: PointerCaptureWindow & {
			dispatchPointer: (
				type: 'pointermove' | 'pointerdown' | 'pointerup',
				event: PointerEventLike
			) => void;
			dispatchKey: (event: KeyEventLike) => void;
		} = {
			location: { origin },
			innerWidth: 1000,
			innerHeight: 500,
			addEventListener,
			removeEventListener,
			dispatchPointer(type, event) {
				for (const fn of pointerListeners.get(type) ?? []) fn(event);
			},
			dispatchKey(event) {
				for (const fn of keyListeners) fn(event);
			}
		};
		return win;
	}

	function makeFakeStream(
		captureHandle: { handle?: string; origin?: string } | null
	): CaptureHandleStream {
		return {
			getVideoTracks: () => [{ getCaptureHandle: () => captureHandle }]
		};
	}

	it('refuses pointer capture when Capture Handle does not prove this very page (another tab, missing handle, or wrong origin)', () => {
		let configuredHandle = '';
		const handle = configurePageCaptureHandle(
			{
				setCaptureHandleConfig: (cfg) => {
					configuredHandle = cfg.handle;
				}
			},
			'https://app.openpo.st'
		);
		expect(handle).toBeTruthy();
		expect(handle).toBe(configuredHandle);

		const win = makeFakeWindow('https://app.openpo.st');
		// Another browser tab (displaySurface === 'browser', but different or absent handle).
		const otherTabStream = makeFakeStream({
			handle: 'other-tab-handle',
			origin: 'https://other.example'
		});
		expect(detectPointerCaptureCapability(otherTabStream, handle, 'https://app.openpo.st')).toBe(
			'none'
		);
		expect(
			detectPointerCaptureCapability(makeFakeStream(null), handle, 'https://app.openpo.st')
		).toBe('none');
		expect(
			detectPointerCaptureCapability(
				makeFakeStream({ handle: handle!, origin: 'https://evil.example' }),
				handle,
				'https://app.openpo.st'
			)
		).toBe('none');

		const session = startPointerCapture({
			screenStream: otherTabStream,
			expectedHandle: handle,
			getStartTimeMs: () => 0,
			targetWindow: win
		});
		expect(session.source).toBe('none');
		win.dispatchPointer('pointerdown', { clientX: 200, clientY: 125, button: 0, target: null });
		expect(session.stop(5000)).toBeUndefined();
	});

	it('captures self-tab clicks proven by Capture Handle, drops Stop click, leaves cursor hidden on clip, and zooms on clicks in one undo', async () => {
		const handle = configurePageCaptureHandle(
			{ setCaptureHandleConfig: () => {} },
			'https://app.openpo.st'
		);
		const win = makeFakeWindow('https://app.openpo.st');
		const selfStream = makeFakeStream({ handle: handle!, origin: 'https://app.openpo.st' });
		expect(detectPointerCaptureCapability(selfStream, handle, 'https://app.openpo.st')).toBe(
			'self-tab'
		);

		let nowMs = 1000;
		const origNow = performance.now.bind(performance);
		performance.now = () => nowMs;
		let track: PointerTrack | undefined;
		try {
			const session = startPointerCapture({
				screenStream: selfStream,
				expectedHandle: handle,
				getStartTimeMs: () => 1000,
				targetWindow: win
			});
			expect(session.source).toBe('self-tab');

			nowMs = 1500;
			win.dispatchPointer('pointermove', { clientX: 150, clientY: 100, button: 0, target: null });
			nowMs = 2000;
			win.dispatchPointer('pointerdown', { clientX: 200, clientY: 125, button: 0, target: null });
			nowMs = 2050;
			win.dispatchPointer('pointerup', { clientX: 200, clientY: 125, button: 0, target: null });
			nowMs = 2800;
			win.dispatchPointer('pointerdown', { clientX: 250, clientY: 140, button: 0, target: null });
			nowMs = 2850;
			win.dispatchPointer('pointerup', { clientX: 250, clientY: 140, button: 0, target: null });
			// Clicking a recorder control button mid-recording must be ignored.
			nowMs = 4500;
			win.dispatchPointer('pointerdown', {
				clientX: 400,
				clientY: 400,
				button: 0,
				target: { closest: (sel: string) => (sel === '[data-recorder-control]' ? {} : null) }
			});
			// Click into input + typing.
			nowMs = 7000;
			win.dispatchPointer('pointerdown', { clientX: 600, clientY: 250, button: 0, target: null });
			nowMs = 7200;
			win.dispatchKey({ key: 'a', metaKey: false, ctrlKey: false, altKey: false });
			nowMs = 8000;
			win.dispatchKey({ key: 'b', metaKey: false, ctrlKey: false, altKey: false });
			nowMs = 9500;
			win.dispatchKey({ key: 'c', metaKey: false, ctrlKey: false, altKey: false });
			// Stop button click right before stop() at t = 9.92s must be dropped!
			nowMs = 10920;
			win.dispatchPointer('pointerdown', { clientX: 500, clientY: 450, button: 0, target: null });
			nowMs = 10960;
			win.dispatchPointer('pointerup', { clientX: 500, clientY: 450, button: 0, target: null });
			nowMs = 11000;
			track = session.stop(nowMs);
		} finally {
			performance.now = origNow;
		}

		expect(track).toBeDefined();
		// 3 real clicks kept; the Stop button click at t = 9.92 s is dropped!
		expect(track!.buttons.filter((b) => b.down)).toHaveLength(3);
		expect(track!.buttons.some((b) => b.time > 9.5)).toBe(false);

		// Cloud document preserves pointerTrack with cursor look OFF (mode: 'hidden', clickRing: false).
		const cloudDoc = createCapturedVideoProjectDocumentFromAssets({
			id: 'proj-1',
			name: 'Tab Recording',
			assets: [
				{
					id: 'asset-screen',
					kind: 'screen',
					fileName: 'screen.webm',
					durationSeconds: 10,
					startOffsetSeconds: 0,
					width: 1920,
					height: 1080,
					preparation: { muted: false },
					pointerTrack: track
				}
			]
		});
		expect(cloudDoc.timeline.pointerTracks).toHaveLength(1);
		expect(cloudDoc.timeline.items[0]).toMatchObject({
			demo: {
				role: 'screen',
				cursor: { trackId: track!.id, mode: 'hidden', clickRing: false, halo: false }
			}
		});

		// In-editor insertRecordingArtifacts saves pointerTrack with cursor look OFF.
		const inserted = await insertRecordingArtifacts(
			'proj-1',
			[
				{
					kind: 'screen',
					blob: new Blob([new Uint8Array(16)], { type: 'video/webm' }),
					mimeType: 'video/webm',
					durationMs: 10_000,
					startOffsetMs: 0,
					sizeBytes: 16,
					scratchId: 's1',
					capture: {
						capturedAt: new Date().toISOString(),
						cursorSupported: true,
						cursorRequested: 'always',
						cursorActual: 'always',
						systemAudioRequested: false,
						systemAudioActive: false,
						systemAudioStatus: 'not-requested'
					},
					pointerTrack: track
				}
			],
			0,
			{
				importVideo: async (_file, opts): Promise<MediaMetadata> => ({
					id: 'media-screen-1',
					storageType: 'handle',
					fileName: 'screen.webm',
					fileSize: 16,
					mimeType: 'video/webm',
					duration: 10,
					width: 1920,
					height: 1080,
					fps: 30,
					codec: 'vp9',
					bitrate: 0,
					tags: opts.tags,
					capture: opts.capture
				}),
				importAudio: async () => {
					throw new Error('unused');
				},
				rollback: async () => {}
			},
			{ isCurrent: () => true }
		);

		expect(timelineStore.pointerTracks).toHaveLength(1);
		const screenItemId = inserted.itemIds[0]!;
		const insertedItem = timelineStore.itemById.get(screenItemId)!;
		expect(
			insertedItem.demo?.role === 'screen' ? insertedItem.demo.cursor : undefined
		).toMatchObject({
			mode: 'hidden',
			clickRing: false,
			halo: false,
			trackId: track!.id
		});
		// Cursor look is off, so nothing is drawn over the picture unasked.
		expect(
			cursorAt(
				insertedItem.demo?.role === 'screen'
					? insertedItem.demo.cursor!
					: {
							mode: 'hidden',
							size: 1.5,
							smoothing: 'smooth',
							halo: false,
							clickRing: false,
							color: '#ffffff'
						},
				track,
				1.0,
				viewport(geometry(insertedItem, 1920, 1080, 1920, 1080), 1, { x: 0.5, y: 0.5 }),
				1080
			)
		).toBeUndefined();

		const undoDepthBefore = commandHistory.undoStack.length;

		// One agent command zooms on all recorded clicks in one undo step even while cursor mode is hidden.
		const reply = await registry.invoke('focus.zoomOnClicks', { itemId: screenItemId });
		expect(reply).toMatchObject({ ok: true, source: 'cursor', count: 2 });
		expect(commandHistory.undoStack.length).toBe(undoDepthBefore + 1);

		const screenItem = timelineStore.itemById.get(screenItemId)!;
		const focusList = screenItem.demo?.role === 'screen' ? (screenItem.demo.focus ?? []) : [];
		expect(focusList).toHaveLength(2);
		// First two close clicks joined into auto-follow zoom; typing click stays still ('manual').
		expect(focusList[0]!.mode).toBe('auto');
		expect(focusList[1]!.mode).toBe('manual');
		expect(focusList[1]!.end).toBeGreaterThanOrEqual(8.5);

		commandHistory.undo();
		const afterUndo = timelineStore.itemById.get(screenItemId)!;
		expect(afterUndo.demo?.role === 'screen' ? afterUndo.demo.focus : undefined).toBeUndefined();
	});

	it('keeps manual typing focus steady even in generateClickAutoZooms directly', () => {
		const track: PointerTrack = {
			id: 't-type',
			samples: [
				{ time: 1, x: 0.4, y: 0.5, glyph: 'text' },
				{ time: 3, x: 0.41, y: 0.5, glyph: 'text' }
			],
			buttons: [{ time: 1, x: 0.4, y: 0.5, button: 0, down: true, glyph: 'text' }]
		};
		const zooms = generateClickAutoZooms(undefined, track, 0, 6);
		expect(zooms).toHaveLength(1);
		expect(zooms[0]!.mode).toBe('manual');
		expect(zooms[0]!.end).toBeGreaterThanOrEqual(3.5);
	});
});

describe('synthetic two-speaker schedule with wide shot on overlap and silence', () => {
	function makeScheduleLevels() {
		const totalSeconds = 36;
		const steps = Math.round(totalSeconds / LEVEL_STEP_SECONDS);
		const aLevels: number[] = [];
		const bLevels: number[] = [];
		for (let i = 0; i < steps; i++) {
			const t = i * LEVEL_STEP_SECONDS;
			let aDb = -70;
			let bDb = -70;
			if (t < 6) {
				aDb = -14;
				// Brief 0.2s backchannel from B at t=3.0..3.2 must NOT flicker.
				bDb = t >= 3.0 && t < 3.2 ? -15 : -36;
			} else if (t < 12) {
				// Brief 0.4s breath pause at t=9.0..9.4 must NOT cut to wide.
				if (t >= 9.0 && t < 9.4) {
					aDb = -68;
					bDb = -68;
				} else {
					bDb = -16;
					aDb = -38;
				}
			} else if (t < 16) {
				// Both speakers talk over each other -> cut to wide!
				aDb = -15;
				bDb = -16;
			} else if (t < 22) {
				aDb = -14;
				bDb = -38;
			} else if (t < 26) {
				// Nobody talks for 4 seconds -> cut to wide!
				aDb = -72;
				bDb = -72;
			} else if (t < 32) {
				bDb = -15;
				aDb = -37;
			} else {
				aDb = -14;
				bDb = -38;
			}
			aLevels.push(aDb);
			bLevels.push(bDb);
		}
		return [
			{ angleId: 'speaker-a', levels: aLevels },
			{ angleId: 'speaker-b', levels: bLevels }
		];
	}

	it('follows both speakers, cuts to wide on overlap and silence, avoids flicker, and respects minimum shot length', () => {
		const mics = makeScheduleLevels();
		const cuts = cutsBySpeaker(mics, {
			minSeconds: 2,
			wide: 'wide',
			overlapSeconds: 1,
			silenceSeconds: 1.8
		});
		expect(cuts).not.toBeNull();
		expect(cuts!.map((c) => c.angleId)).toEqual([
			'speaker-a',
			'speaker-b',
			'wide',
			'speaker-a',
			'wide',
			'speaker-b',
			'speaker-a'
		]);

		// Every shot meets minimum shot length of 2s.
		for (let i = 1; i < cuts!.length; i++) {
			expect(cuts![i]!.at - cuts![i - 1]!.at).toBeGreaterThanOrEqual(2 - 1e-6);
		}

		// Cut timings match the known schedule closely.
		expect(Math.abs(cuts![1]!.at - 6)).toBeLessThan(0.5);
		expect(Math.abs(cuts![2]!.at - 12)).toBeLessThan(0.6);
		expect(Math.abs(cuts![3]!.at - 16)).toBeLessThan(0.6);
		expect(Math.abs(cuts![4]!.at - 22.4)).toBeLessThan(0.8);
		expect(Math.abs(cuts![5]!.at - 26)).toBeLessThan(0.6);
		expect(Math.abs(cuts![6]!.at - 32)).toBeLessThan(0.6);
	});

	it('rejects a shared microphone and never treats a dead-silent track as active speech', () => {
		const steps = 100;
		const shared = Array.from({ length: steps }, (_, i) => (i % 20 < 15 ? -16 : -65));
		expect(
			cutsBySpeaker(
				[
					{ angleId: 'a', levels: shared },
					{ angleId: 'b', levels: shared.map((v) => v - 2) }
				],
				{ minSeconds: 2, wide: 'wide' }
			)
		).toBeNull();

		// Dead-silent track (-120 dB) vs one active track must return null (only 1 speaker ever led).
		expect(
			cutsBySpeaker(
				[
					{ angleId: 'a', levels: shared },
					{ angleId: 'b', levels: Array.from({ length: steps }, () => -120) }
				],
				{ minSeconds: 2 }
			)
		).toBeNull();
	});
});

describe('Trim dead time in screen recordings using clip.speed ripple + speed sign', () => {
	it('finds only stretches that are both visually still and audibly quiet, then speeds them up with ripple and badges in one undo', async () => {
		const visualActivity = Array.from({ length: 200 }, (_, i) => {
			const time = i * 0.1;
			const active = time < 2 || (time >= 12 && time < 14) || time >= 19;
			return { time, changedFraction: active ? 0.02 : 0, active };
		});
		const audioLevels = Array.from({ length: 200 }, (_, i) => {
			const time = i * 0.1;
			// Someone talks during 7..12s while the screen is still -> must NOT be trimmed!
			return time >= 7 && time < 12 ? -16 : -70;
		});

		const intervals = findDeadTimeIntervals({
			clipStart: 0,
			clipEnd: 20,
			visualActivity,
			audioLevels,
			options: { minDeadSeconds: 2, paddingSeconds: 0.3 }
		});
		expect(intervals).toHaveLength(2);
		expect(intervals[0]!.start).toBeCloseTo(2.3, 1);
		expect(intervals[0]!.end).toBeCloseTo(6.7, 1);
		expect(intervals[1]!.start).toBeCloseTo(14.3, 1);
		expect(intervals[1]!.end).toBeCloseTo(18.7, 1);
		expect(formatSpeedSign(4)).toBe('4×');
		expect(formatSpeedSign(2.5)).toBe('2.5×');

		// Set up timeline: 20s screen clip + linked mic audio + following clip + marker at 20s.
		const tracks = createDefaultTracks();
		const videoTrack = tracks.find((t) => t.kind === 'video')!;
		const audioTrack = tracks.find((t) => t.kind === 'audio')!;
		timelineStore.setAll({ tracks, fps: 30 });
		timelineStore._setItems([
			{
				id: 'screen-main',
				trackId: videoTrack.id,
				type: 'video',
				from: 0,
				durationInFrames: 600,
				sourceStart: 0,
				sourceEnd: 600,
				sourceDuration: 600,
				sourceFps: 30,
				label: 'Screen',
				mediaId: 'm-screen',
				linkedGroupId: 'rec-1'
			},
			{
				id: 'mic-main',
				trackId: audioTrack.id,
				type: 'audio',
				from: 0,
				durationInFrames: 600,
				sourceStart: 0,
				sourceEnd: 600,
				sourceDuration: 600,
				sourceFps: 30,
				label: 'Mic',
				mediaId: 'm-mic',
				linkedGroupId: 'rec-1'
			},
			{
				id: 'outro',
				trackId: videoTrack.id,
				type: 'video',
				from: 600,
				durationInFrames: 90,
				sourceStart: 0,
				sourceEnd: 90,
				sourceDuration: 90,
				sourceFps: 30,
				label: 'Outro',
				mediaId: 'm-outro'
			}
		]);
		const outroMarkerId = addMarker(600);
		const undoBefore = commandHistory.undoStack.length;

		const reply = await registry.invoke('demo.trimDeadTime', {
			itemId: 'screen-main',
			intervals,
			speed: 4,
			showSpeedBadge: true
		});
		expect(reply).toMatchObject({
			ok: true,
			changed: true,
			trimmedCount: 2,
			speed: 4
		});
		expect(commandHistory.undoStack.length).toBe(undoBefore + 1);

		// Two dead stretches of 4.4 s each at 4x save ~6.6 s total (198 frames).
		const saved = 'savedSeconds' in reply ? Number(reply.savedSeconds) : 0;
		expect(saved).toBeGreaterThan(6.2);
		expect(saved).toBeLessThan(7.0);

		// Outro clip and marker rippled left cleanly with zero gaps.
		const mainPieces = timelineStore.items
			.filter((i) => i.trackId === videoTrack.id)
			.toSorted((a, b) => a.from - b.from);
		for (let i = 1; i < mainPieces.length; i++) {
			expect(mainPieces[i]!.from).toBe(
				mainPieces[i - 1]!.from + mainPieces[i - 1]!.durationInFrames
			);
		}
		const outro = timelineStore.itemById.get('outro')!;
		expect(outro.from).toBeLessThan(410);
		expect(timelineStore.markers.find((m) => m.id === outroMarkerId)?.frame).toBe(outro.from);

		// Two compact `4×` speed signs sit on ONE overlay track aligned to the two sped-up clips.
		const badges = timelineStore.items.filter((i) => i.type === 'text' && i.text === '4×');
		expect(badges).toHaveLength(2);
		expect(new Set(badges.map((b) => b.trackId)).size).toBe(1);
		const spedClips = mainPieces.filter((c) => c.speed === 4);
		expect(spedClips).toHaveLength(2);
		expect(badges.map((b) => [b.from, b.durationInFrames])).toEqual(
			spedClips.map((c) => [c.from, c.durationInFrames])
		);

		// One undo restores everything cleanly.
		commandHistory.undo();
		expect(timelineStore.items.filter((i) => i.type === 'text')).toHaveLength(0);
		expect(timelineStore.itemById.get('screen-main')?.durationInFrames).toBe(600);
		expect(timelineStore.itemById.get('outro')?.from).toBe(600);
		expect(timelineStore.markers.find((m) => m.id === outroMarkerId)?.frame).toBe(600);
	});

	it('listens to overlapping voice-overs, excludes explicit Music tracks, and stops on failed audio reads', async () => {
		const tracks = createDefaultTracks();
		const videoTrack = tracks.find((t) => t.kind === 'video')!;
		const voiceTrack = tracks.find((t) => t.kind === 'audio')!;
		voiceTrack.name = 'Voiceover';
		const musicTrack = {
			...voiceTrack,
			id: 'track-music',
			name: 'Music',
			order: voiceTrack.order + 1
		};
		timelineStore.setAll({ tracks: [...tracks, musicTrack], fps: 30 });
		expect(isMusicRoleTrack(musicTrack)).toBe(true);
		expect(isMusicRoleTrack(voiceTrack)).toBe(false);

		const screenItem: TimelineItem = {
			id: 'screen-no-audio',
			trackId: videoTrack.id,
			type: 'video',
			from: 0,
			durationInFrames: 300,
			sourceStart: 0,
			sourceEnd: 300,
			sourceDuration: 300,
			sourceFps: 30,
			label: 'Screen',
			mediaId: 'm-silent-screen'
		};
		const voiceItem: TimelineItem = {
			id: 'vo-1',
			trackId: voiceTrack.id,
			type: 'audio',
			from: 90,
			durationInFrames: 120,
			sourceStart: 0,
			sourceEnd: 120,
			sourceDuration: 120,
			sourceFps: 30,
			label: 'VO',
			mediaId: 'm-vo'
		};
		const musicItem: TimelineItem = {
			id: 'bgm-1',
			trackId: musicTrack.id,
			type: 'audio',
			from: 0,
			durationInFrames: 300,
			sourceStart: 0,
			sourceEnd: 300,
			sourceDuration: 300,
			sourceFps: 30,
			label: 'Song',
			mediaId: 'm-music'
		};
		timelineStore._setItems([screenItem, voiceItem, musicItem]);

		const makeMedia = (id: string, hasAudio: boolean): MediaMetadata => ({
			id,
			storageType: 'handle',
			fileName: `${id}.mp4`,
			fileSize: 16,
			mimeType: hasAudio ? 'audio/mp4' : 'video/mp4',
			duration: 10,
			width: 1280,
			height: 720,
			fps: 30,
			codec: 'aac',
			bitrate: 0,
			tags: [],
			hasAudio
		});
		mediaPool.clear();
		mediaPool.upsert(makeMedia('m-silent-screen', false), 'ready');
		mediaPool.upsert(makeMedia('m-vo', true), 'ready');
		mediaPool.upsert(makeMedia('m-music', true), 'ready');

		// Voice-over is included; explicit Music track is excluded.
		const audible = collectAudibleClipsForRange(
			screenItem,
			timelineStore.items,
			timelineStore.tracks
		);
		expect(audible.map((i) => i.id)).toEqual(['screen-no-audio', 'vo-1']);

		// Combined audio levels include voice-over speech at 3..7 s and skip the silent screen video.
		const controller = new AbortController();
		const levels = await measureClipCombinedAudioLevels(screenItem, {
			signal: controller.signal,
			onProgress: () => {},
			readLevels: async (mediaId) => {
				expect(mediaId).toBe('m-vo');
				return [Array.from({ length: 40 }, () => -15)];
			}
		});
		expect(levels).toBeDefined();
		expect(levels![5]).toBeNull();
		expect(levels![40]).toBe(-15);

		// A failed sound read MUST throw AudioReadFailureError instead of falling back to picture alone.
		await expect(
			measureClipCombinedAudioLevels(screenItem, {
				signal: controller.signal,
				onProgress: () => {},
				readLevels: async () => {
					throw new Error('decoder crashed');
				}
			})
		).rejects.toBeInstanceOf(AudioReadFailureError);
		mediaPool.clear();
	});

	it('stops when a locked track overlaps the range and reports rippled unlocked tracks', async () => {
		const tracks = createDefaultTracks();
		const videoTrack = tracks.find((t) => t.kind === 'video')!;
		const otherTrack = {
			...videoTrack,
			id: 'track-broll',
			name: 'B-roll',
			locked: true,
			syncLock: true,
			order: videoTrack.order - 1
		};
		timelineStore.setAll({ tracks: [otherTrack, ...tracks], fps: 30 });
		timelineStore._setItems([
			{
				id: 'screen-main',
				trackId: videoTrack.id,
				type: 'video',
				from: 0,
				durationInFrames: 300,
				sourceStart: 0,
				sourceEnd: 300,
				sourceDuration: 300,
				sourceFps: 30,
				label: 'Screen',
				mediaId: 'm-screen'
			},
			{
				id: 'locked-broll',
				trackId: otherTrack.id,
				type: 'video',
				from: 180,
				durationInFrames: 60,
				sourceStart: 0,
				sourceEnd: 60,
				sourceDuration: 60,
				sourceFps: 30,
				label: 'Callout',
				mediaId: 'm-broll'
			}
		]);

		const lockedReply = await registry.invoke('demo.trimDeadTime', {
			itemId: 'screen-main',
			intervals: [{ start: 2, end: 6 }],
			speed: 4
		});
		expect(lockedReply.ok).toBe(false);
		if (!lockedReply.ok) {
			expect(lockedReply.code).toBe('locked');
			expect(lockedReply.message).toContain('B-roll');
		}
		// Timeline untouched on locked failure.
		expect(timelineStore.itemById.get('screen-main')?.durationInFrames).toBe(300);

		// Unlock B-roll: now it ripples and reports B-roll in rippledTrackNames and notice.
		otherTrack.locked = false;
		timelineStore._setTracks([otherTrack, ...tracks]);
		const unlockedReply = await registry.invoke('demo.trimDeadTime', {
			itemId: 'screen-main',
			intervals: [{ start: 2, end: 6 }],
			speed: 4
		});
		expect(unlockedReply).toMatchObject({
			ok: true,
			changed: true,
			rippledTrackNames: ['B-roll']
		});
		if (unlockedReply.ok) {
			expect(unlockedReply.notice).toContain('B-roll');
		}
	});
});

describe('Agent command catalog exposure', () => {
	it('exposes focus.zoomOnClicks, demo.trimDeadTime, and multicam.autoSwitch with descriptions and schemas, and hides duplicate focus.autoFromCursor', () => {
		const unregister = editorCommands.register([...demoCommands, ...multicamCommands]);
		try {
			const entries = new Map(agentCommandEntries().map((entry) => [entry.id, entry]));
			for (const id of ['focus.zoomOnClicks', 'demo.trimDeadTime', 'multicam.autoSwitch']) {
				const entry = entries.get(id);
				expect(entry).toBeDefined();
				expect(entry!.exclusive).toBe(true);
				expect(entry!.description && entry!.description.length).toBeGreaterThan(40);
				expect(entry!.description && entry!.description.length).toBeLessThan(300);
				expect(entry!.args_schema).toBeDefined();
			}
			expect(entries.has('focus.autoFromCursor')).toBe(false);
			expect(editorCommands.get('focus.autoFromCursor')?.agent).toBe(false);
			expect(editorCommands.get('focus.autoFromCursor')?.agentReplacement).toBe(
				'focus.zoomOnClicks'
			);
		} finally {
			unregister();
		}
	});
});
