import { describe, expect, it } from 'vitest';
import { defaultTransform } from './document';
import {
	layerArtworkEqual,
	layerDecorationNeedsRebuild,
	pageBackgroundEqual
} from './layer-equality';
import type { ImageEditorLayer } from './types';

function cardLayer(overrides: Partial<ImageEditorLayer> = {}): ImageEditorLayer {
	return {
		id: 'shape-1',
		type: 'shape',
		name: 'Shape',
		visible: true,
		locked: false,
		opacity: 1,
		transform: defaultTransform(120, 80, 10, 20),
		shape: {
			kind: 'rounded_rectangle',
			fill: '#f97316',
			stroke: '#111827',
			stroke_width: 2,
			radius: 12
		},
		effects: {
			blend_mode: 'normal',
			stroke: { color: '#ffffff', opacity: 1, width: 4, position: 'outside' },
			inner_shadow: { color: '#000000', opacity: 0.3, blur: 10, angle: 45, distance: 4 }
		},
		...overrides
	};
}

describe('what a layer edit asks to be drawn again', () => {
	it('avoids decoration rebuilds for pure position, rotation, opacity, or drop-shadow edits', () => {
		const base = cardLayer();
		expect(
			layerDecorationNeedsRebuild(base, {
				...base,
				transform: { ...base.transform, x: 200, y: 300, rotation: 45, flip_x: true },
				opacity: 0.5,
				effects: {
					...base.effects!,
					blend_mode: 'multiply',
					drop_shadow: { color: '#000000', opacity: 0.4, blur: 16, angle: 90, distance: 8 },
					stroke: { ...base.effects!.stroke!, opacity: 0.6 }
				}
			})
		).toBe(false);

		expect(
			layerDecorationNeedsRebuild(base, {
				...base,
				effects: {
					...base.effects!,
					stroke: { ...base.effects!.stroke!, width: 8 }
				}
			})
		).toBe(true);

		expect(
			layerDecorationNeedsRebuild(base, {
				...base,
				transform: { ...base.transform, width: 200 }
			})
		).toBe(true);
	});

	it('keeps the artwork of a layer that is only moved, turned, faded or renamed', () => {
		const base = cardLayer();
		const placed = { ...base.transform, x: 300, y: -20, rotation: 80, flip_y: true };
		expect(
			layerArtworkEqual(base, { ...base, name: 'Renamed', opacity: 0.2, transform: placed })
		).toBe(true);
		expect(layerArtworkEqual(base, { ...base, transform: { ...base.transform, height: 81 } })).toBe(
			false
		);
		expect(layerArtworkEqual(base, { ...base, shape: { ...base.shape!, fill: '#000000' } })).toBe(
			false
		);
	});

	it('compares page backgrounds by what they show', () => {
		expect(
			pageBackgroundEqual(
				{ type: 'solid', color: '#ffffff', opacity: 1 },
				{ type: 'solid', color: '#ffffff', opacity: 1 }
			)
		).toBe(true);
		expect(
			pageBackgroundEqual(
				{ type: 'solid', color: '#ffffff', opacity: 1 },
				{ type: 'solid', color: '#000000', opacity: 1 }
			)
		).toBe(false);
	});
});
