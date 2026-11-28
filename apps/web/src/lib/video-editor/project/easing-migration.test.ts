import { describe, expect, it } from 'vitest';
import { migrateLegacyEasing, migrateProjectEasings } from './easing-migration';
import { evaluateEasing } from '../timeline/easing';
import type { Project } from './types';

// Pre-schema-15 curves, written out independently of the production code.
const legacy = {
	'ease-in': (p: number) => p * p,
	'ease-out': (p: number) => p * (2 - p),
	'ease-in-out': (p: number) => (p < 0.5 ? 2 * p * p : -1 + (4 - 2 * p) * p)
};

function maxDifference(label: keyof typeof legacy, tolerance: number): number {
	const migrated = migrateLegacyEasing(label, null);
	let worst = 0;
	for (let step = 0; step <= 200; step++) {
		const p = step / 200;
		worst = Math.max(
			worst,
			Math.abs(evaluateEasing(p, migrated.easing, migrated.easingConfig) - legacy[label](p))
		);
	}
	expect(worst).toBeLessThan(tolerance);
	return worst;
}

describe('legacy easing migration', () => {
	it('keeps the old quadratic curves as custom beziers', () => {
		maxDifference('ease-in', 1e-5);
		maxDifference('ease-out', 1e-5);
		maxDifference('ease-in-out', 0.0035);
		expect(migrateLegacyEasing('ease-in', null).easing).toBe('cubic-bezier');
	});

	it('names stored beziers that are exactly a named curve', () => {
		expect(
			migrateLegacyEasing('ease-in', {
				type: 'cubic-bezier',
				bezier: { x1: 0.42, y1: 0, x2: 1, y2: 1 }
			})
		).toEqual({ easing: 'ease-in' });
		expect(
			migrateLegacyEasing('cubic-bezier', {
				type: 'cubic-bezier',
				bezier: { x1: 0.16, y1: 1, x2: 0.3, y2: 1 }
			})
		).toEqual({ easing: 'snappy' });
		expect(migrateLegacyEasing('cubic-bezier', null)).toEqual({ easing: 'smooth' });
	});

	it('keeps any other bezier or spring exactly', () => {
		const bezier = { x1: 0.7, y1: 0, x2: 0.84, y2: 0 };
		expect(migrateLegacyEasing('cubic-bezier', { type: 'cubic-bezier', bezier })).toEqual({
			easing: 'cubic-bezier',
			easingConfig: { type: 'cubic-bezier', bezier }
		});
		// The old config won over the label: a spring config under a bezier label stays a spring.
		const spring = { tension: 220, friction: 18, mass: 0.9 };
		expect(migrateLegacyEasing('cubic-bezier', { type: 'spring', spring })).toEqual({
			easing: 'spring',
			easingConfig: { type: 'spring', spring }
		});
		expect(migrateLegacyEasing('hold', null)).toEqual({ easing: 'hold' });
		expect(migrateLegacyEasing(undefined, null)).toEqual({ easing: 'linear' });
	});

	it('migrates every keyframe store in the project', () => {
		const item = {
			id: 'clip',
			trackId: 't',
			from: 0,
			durationInFrames: 30,
			label: '',
			type: 'video',
			keyframes: {
				opacity: {
					frames: [0, 10, 20],
					values: [0, 1, 0],
					easings: ['ease-in-out', 'hold', 'linear']
				}
			},
			speedRamp: [
				{ id: 's1', sourceFrame: 0, speed: 1, easing: 'ease-out' },
				{ id: 's2', sourceFrame: 20, speed: 2, easing: 'linear' }
			]
		};
		const stored = {
			timeline: { tracks: [], items: [item], compositions: [] },
			animationPresets: [
				{
					id: 'preset',
					name: 'Preset',
					sourceItemType: 'video',
					properties: [
						{
							property: 'opacity',
							keyframes: [{ id: 'k', frame: 0, value: 0, easing: 'ease-in' }]
						}
					],
					effects: [],
					sourceDurationInFrames: 30,
					createdAt: 0
				}
			]
		};
		// Saved projects arrive as JSON with the pre-15 easing labels.
		const project: Project = JSON.parse(JSON.stringify(stored));
		const migrated = migrateProjectEasings(project);
		const migratedItem = migrated.timeline!.items[0]!;
		expect(migratedItem.keyframes?.opacity?.easings).toEqual(['cubic-bezier', 'hold', 'linear']);
		expect(migratedItem.keyframes?.opacity?.easingConfigs?.[0]?.bezier).toBeDefined();
		expect(migratedItem.speedRamp?.[0]).toMatchObject({
			easing: 'cubic-bezier',
			easingConfig: { type: 'cubic-bezier' }
		});
		expect(migrated.animationPresets?.[0]?.properties[0]?.keyframes[0]?.easing).toBe(
			'cubic-bezier'
		);
	});
});

describe('named easing curves', () => {
	it('start at 0, end at 1 and hold until the next key', () => {
		for (const easing of ['linear', 'smooth', 'snappy', 'overshoot', 'bouncy-spring'] as const) {
			expect(evaluateEasing(0, easing)).toBe(0);
			expect(evaluateEasing(1, easing)).toBe(1);
		}
		expect(evaluateEasing(0.99, 'hold')).toBe(0);
		expect(evaluateEasing(0.5, 'smooth')).toBeCloseTo(0.5, 6);
		expect(evaluateEasing(0.5, 'ease-in')).toBeLessThan(0.5);
		expect(evaluateEasing(0.5, 'ease-out')).toBeGreaterThan(0.5);
	});

	it('lets springs overshoot more as they get bouncier', () => {
		const peak = (easing: 'gentle-spring' | 'bouncy-spring' | 'wobbly-spring') =>
			Math.max(...Array.from({ length: 101 }, (_, step) => evaluateEasing(step / 100, easing)));
		expect(peak('gentle-spring')).toBeLessThan(peak('bouncy-spring'));
		expect(peak('bouncy-spring')).toBeLessThan(peak('wobbly-spring'));
	});
});
