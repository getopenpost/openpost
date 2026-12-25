import { describe, expect, it } from 'vitest';
import { buildAutoClusters, edgeSnap, generateClickAutoZooms } from './auto-zoom.ts';
import { parseCursor } from './cursor-import.ts';
import { cursorAt, cursorDefaults } from './cursor-timeline.ts';
import { focusAt } from './focus-timeline.ts';
import { geometry, viewport } from './focus-geometry.ts';
import type { PointerTrack, TimelineItem } from '../project/types.ts';

describe('Cap cursor import + Auto-follow clustering + click auto-zooms', () => {
	it('parses Cap time_ms and cursor_num events and derives click coordinates from moves', () => {
		const capJson = JSON.stringify({
			moves: [
				{ time_ms: 0, x: 0.1, y: 0.2, cursor_id: 'arrow' },
				{ time_ms: 1000, x: 0.8, y: 0.7, cursor_id: 'pointingHand' },
				{ time_ms: 2000, x: 0.5, y: 0.5, cursor_id: 'iBeam' }
			],
			clicks: [
				{ time_ms: 1000, cursor_num: 0, down: true, cursor_id: 'pointingHand' },
				{ time_ms: 1050, cursor_num: 0, down: false, cursor_id: 'pointingHand' }
			]
		});
		const track = parseCursor(capJson);
		expect(track.samples).toHaveLength(3);
		expect(track.samples[1]).toMatchObject({ time: 1, x: 0.8, y: 0.7, glyph: 'hand' });
		expect(track.samples[2].glyph).toBe('text');
		expect(track.buttons).toHaveLength(2);
		expect(track.buttons[0]).toMatchObject({ time: 1, button: 0, down: true, x: 0.8, y: 0.7 });
	});

	it('edgeSnap reaches 0 and 1 cleanly inside the snap margin', () => {
		expect(edgeSnap(0.1, 0.25)).toBe(0);
		expect(edgeSnap(0.5, 0.25)).toBeCloseTo(0.5, 3);
		expect(edgeSnap(0.9, 0.25)).toBe(1);
		expect(edgeSnap(0.25, 0)).toBeCloseTo(0.25, 5);
	});

	it('clusters cursor moves inside 50%x70% dead zones and smoothly re-aims in Auto mode', () => {
		const track: PointerTrack = {
			id: 'track-1',
			samples: [
				{ time: 0.5, x: 0.15, y: 0.2 },
				{ time: 1.0, x: 0.2, y: 0.25 }, // inside 0.25x0.35 dead zone at 2x
				{ time: 2.0, x: 0.85, y: 0.8 }, // jumps far right/bottom -> new cluster
				{ time: 2.5, x: 0.88, y: 0.82 }
			],
			buttons: []
		};
		const crop = { x: 0, y: 0, width: 1, height: 1 };
		const clusters = buildAutoClusters(track.samples, 0, 4, 2, crop, 0.25);
		expect(clusters).toHaveLength(2);
		expect(clusters[0].x).toBe(0); // edge-snapped left
		expect(clusters[1].x).toBe(1); // edge-snapped right

		const item: TimelineItem = {
			id: 'screen',
			trackId: 'v1',
			type: 'video',
			from: 0,
			durationInFrames: 180,
			sourceStart: 0,
			sourceEnd: 180,
			sourceFps: 30,
			sourceWidth: 1920,
			sourceHeight: 1080,
			label: 'Demo',
			demo: {
				role: 'screen',
				focus: [
					{
						id: 'auto-1',
						start: 0.2,
						end: 3.5,
						target: { x: 0.5, y: 0.5 },
						zoom: 2,
						motion: 'smooth',
						mode: 'auto',
						edgeSnapRatio: 0.25
					}
				],
				cursor: { ...cursorDefaults, trackId: 'track-1' }
			}
		};
		const g = geometry(item, 1920, 1080);
		const early = focusAt(item, 30, 1.2, g, track);
		const late = focusAt(item, 30, 3.0, g, track);
		expect(early.amount).toBeGreaterThan(1.9);
		expect(early.center.x).toBeLessThan(0.15);
		expect(late.center.x).toBeGreaterThan(0.85);
	});

	it('generates non-overlapping click auto-zooms and preserves existing authored zooms', () => {
		const track: PointerTrack = {
			id: 't',
			samples: [
				{ time: 1, x: 0.2, y: 0.2 },
				{ time: 1.8, x: 0.25, y: 0.22 },
				{ time: 6, x: 0.8, y: 0.7 }
			],
			buttons: [
				{ time: 1, x: 0.2, y: 0.2, button: 0, down: true },
				{ time: 1.8, x: 0.25, y: 0.22, button: 0, down: true },
				{ time: 6, x: 0.8, y: 0.7, button: 0, down: true }
			]
		};
		const all = generateClickAutoZooms(undefined, track, 0, 10);
		expect(all).toHaveLength(2);
		expect(all[0].mode).toBe('auto');
		expect(all[0].start).toBeCloseTo(0.65, 2);
		expect(all[0].end).toBeCloseTo(2.9, 2);
		expect(all[1].start).toBeCloseTo(5.65, 2);

		// Existing zoom overlapping the first burst wins; second burst is still created.
		const existing = [
			{
				id: 'authored',
				start: 0.5,
				end: 2.0,
				target: { x: 0.5, y: 0.5 },
				zoom: 2,
				motion: 'smooth' as const
			}
		];
		const nonConflicting = generateClickAutoZooms(undefined, track, 0, 10, existing);
		expect(nonConflicting).toHaveLength(1);
		expect(nonConflicting[0].start).toBeCloseTo(5.65, 2);
	});

	it('stays well under frame budget on a 10-minute 60 Hz Cap track with 600 clicks and 10,000 samples', () => {
		// 10 minutes at 60 Hz = 36,000 moves + 600 click down/up pairs
		const moves = Array.from({ length: 36_000 }, (_, i) => ({
			time_ms: (i * 1000) / 60,
			x: 0.5 + 0.4 * Math.sin(i / 400),
			y: 0.5 + 0.35 * Math.cos(i / 520),
			cursor_id: 'arrow'
		}));
		const clicks = Array.from({ length: 300 }, (_, i) => [
			{ time_ms: (i * 2 + 0.5) * 1000, cursor_num: 0, down: true, cursor_id: 'arrow' },
			{ time_ms: (i * 2 + 0.55) * 1000, cursor_num: 0, down: false, cursor_id: 'arrow' }
		]).flat();

		const track = parseCursor(JSON.stringify({ moves, clicks }));
		expect(track.samples.length).toBeGreaterThan(20_000);
		expect(track.samples.length).toBeLessThan(36_000);

		const t0 = performance.now();
		const autoZooms = generateClickAutoZooms(undefined, track, 0, 600);
		expect(autoZooms.length).toBeGreaterThan(20);

		const cursor = { ...cursorDefaults, trackId: track.id };
		const item: TimelineItem = {
			id: 'long-demo',
			trackId: 'v1',
			type: 'video',
			from: 0,
			durationInFrames: 36_000,
			sourceStart: 0,
			sourceEnd: 36_000,
			sourceFps: 60,
			sourceWidth: 3840,
			sourceHeight: 2160,
			label: 'Long 4K Demo',
			demo: { role: 'screen', focus: autoZooms, cursor }
		};
		const g = geometry(item, 1080, 1920);
		// Warm precompute + 10,000 random-access frame evaluations (focusAt + viewport + cursorAt)
		let acc = 0;
		for (let i = 0; i < 10_000; i++) {
			const sec = ((i * 73) % 60000) / 100;
			const pose = focusAt(item, 60, sec, g, track);
			const view = viewport(g, pose.amount, pose.center);
			const ptr = cursorAt(cursor, track, sec, view, 1080);
			acc += pose.amount + (ptr?.x ?? 0);
		}
		const elapsedMs = performance.now() - t0;
		expect(acc).toBeGreaterThan(0);
		// Searching the whole track for every frame would take many times longer than this, also on a busy machine.
		expect(elapsedMs).toBeLessThan(5_000);
	});
});
