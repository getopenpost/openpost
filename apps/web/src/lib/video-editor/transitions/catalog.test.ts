import { describe, expect, it } from 'vitest';
import { CURATED_TRANSITION_IDS, transitionCatalog } from './catalog';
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

describe('transition catalog', () => {
	it('lists about a dozen curated transitions in order, all registered', () => {
		const { curated, all } = transitionCatalog();

		expect(curated.map((definition) => definition.id)).toEqual([...CURATED_TRANSITION_IDS]);
		expect(curated).toHaveLength(12);
		const allIds = all.map((definition) => definition.id);
		for (const definition of curated) expect(allIds).toContain(definition.id);
		expect(new Set(allIds).size).toBe(allIds.length);
	});

	it('registers none of the retired ids and keeps one Iris and one Shape reveal', () => {
		for (const id of RETIRED_IDS) expect(transitionRegistry.has(id)).toBe(false);
		const iris = transitionRegistry.getDefinition('iris');
		const shapeReveal = transitionRegistry.getDefinition('shapeReveal');

		const irisShapes = iris?.parameters?.find((parameter) => parameter.key === 'shape');
		expect(irisShapes?.type).toBe('select');
		expect(irisShapes?.defaultValue).toBe('circle');
		expect(irisShapes?.options?.map((option) => option.value).sort()).toEqual(
			[
				'arrow',
				'circle',
				'cross',
				'diamond',
				'eye',
				'hexagon',
				'oval',
				'pentagon',
				'square',
				'triangle'
			].sort()
		);
		expect(shapeReveal?.parameters?.[0]?.options?.map((option) => option.value)).toEqual([
			'box',
			'heart',
			'star',
			'triangleLeft',
			'triangleRight'
		]);
	});

	it('only the circle Iris renders on the GPU', () => {
		const renderer = transitionRegistry.getRenderer('iris');

		expect(renderer?.usesGpu?.(undefined)).toBe(true);
		expect(renderer?.usesGpu?.({ shape: 'circle' })).toBe(true);
		expect(renderer?.usesGpu?.({ shape: 'hexagon' })).toBe(false);
	});
});

describe('normalizeTransitionPresentation', () => {
	it('maps retired ids to the merged transition with a shape property', () => {
		expect(normalizeTransitionPresentation('hexagonIris')).toEqual({
			presentation: 'iris',
			properties: { shape: 'hexagon' }
		});
		expect(normalizeTransitionPresentation('heartShape', { other: 1 })).toEqual({
			presentation: 'shapeReveal',
			properties: { other: 1, shape: 'heart' }
		});
		expect(normalizeTransitionPresentation('nonAdditiveDissolve')).toEqual({
			presentation: 'dissolve',
			properties: undefined
		});
	});

	it('leaves current ids and their properties untouched', () => {
		const properties = { shape: 'eye' };

		expect(normalizeTransitionPresentation('iris', properties)).toEqual({
			presentation: 'iris',
			properties
		});
		expect(normalizeTransitionPresentation('unknownCustom')).toEqual({
			presentation: 'unknownCustom',
			properties: undefined
		});
	});

	it('maps every retired id to a registered transition', () => {
		for (const id of RETIRED_IDS) {
			expect(transitionRegistry.has(normalizeTransitionPresentation(id).presentation)).toBe(true);
		}
	});
});
