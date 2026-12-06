import { describe, expect, it } from 'vitest';
import { transitionRegistry } from './index';
import { normalizeTransitionPresentation } from './presentation-aliases';

const RETIRED_IDS = [
	'arrowIris',
	'crossIris',
	'diamondIris',
	'eyeIris',
	'hexagonIris',
	'ovalIris',
	'pentagonIris',
	'squareIris',
	'triangleIris',
	'boxShape',
	'heartShape',
	'starShape',
	'triangleLeftShape',
	'triangleRightShape',
	'nonAdditiveDissolve'
];

describe('saved transition compatibility', () => {
	it('maps every retired id to a registered transition', () => {
		for (const id of RETIRED_IDS) {
			expect(transitionRegistry.has(normalizeTransitionPresentation(id).presentation)).toBe(true);
		}
	});
});
