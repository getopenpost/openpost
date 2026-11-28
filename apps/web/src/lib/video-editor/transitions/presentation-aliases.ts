import type { TransitionPropertyValue } from '../project/types';

/** Presentation ids that collapsed into one transition with a `shape` property. */
const SHAPE_ALIASES: Record<string, { presentation: string; shape: string }> = {
	arrowIris: { presentation: 'iris', shape: 'arrow' },
	crossIris: { presentation: 'iris', shape: 'cross' },
	diamondIris: { presentation: 'iris', shape: 'diamond' },
	eyeIris: { presentation: 'iris', shape: 'eye' },
	hexagonIris: { presentation: 'iris', shape: 'hexagon' },
	ovalIris: { presentation: 'iris', shape: 'oval' },
	pentagonIris: { presentation: 'iris', shape: 'pentagon' },
	squareIris: { presentation: 'iris', shape: 'square' },
	triangleIris: { presentation: 'iris', shape: 'triangle' },
	boxShape: { presentation: 'shapeReveal', shape: 'box' },
	heartShape: { presentation: 'shapeReveal', shape: 'heart' },
	starShape: { presentation: 'shapeReveal', shape: 'star' },
	triangleLeftShape: { presentation: 'shapeReveal', shape: 'triangleLeft' },
	triangleRightShape: { presentation: 'shapeReveal', shape: 'triangleRight' }
};

/** Presentation ids removed because they render the same as another transition. */
const RENAMED_PRESENTATIONS: Record<string, string> = {
	nonAdditiveDissolve: 'dissolve'
};

export interface NormalizedTransitionPresentation {
	presentation: string;
	properties: Record<string, TransitionPropertyValue> | undefined;
}

/**
 * Maps a retired presentation id to its current transition and properties.
 * Current ids pass through unchanged, so every external entry point can call it.
 */
export function normalizeTransitionPresentation(
	id: string,
	properties?: Record<string, TransitionPropertyValue>
): NormalizedTransitionPresentation {
	const alias = SHAPE_ALIASES[id];
	if (alias) {
		return {
			presentation: alias.presentation,
			properties: { ...properties, shape: alias.shape }
		};
	}
	return { presentation: RENAMED_PRESENTATIONS[id] ?? id, properties };
}
