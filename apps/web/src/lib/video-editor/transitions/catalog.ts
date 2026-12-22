import { localizedTransitionLabel } from './labels';
import { registerBuiltinTransitions } from './register-builtins';
import { transitionRegistry } from './registry';
import type { TransitionDefinition } from './types';

/** The transitions the browser shows first, in display order. Everything else is under "Show all". */
const CURATED_TRANSITION_IDS = [
	'fade',
	'dipToColorDissolve',
	'slide',
	'wipe',
	'iris',
	'lensWarpZoom',
	'blurDissolve',
	'bokehBlur',
	'glitch',
	'lightLeakBurn',
	'flip',
	'clockWipe',
	'barnDoor'
] as const;

function localized(definition: TransitionDefinition): TransitionDefinition {
	return { ...definition, label: localizedTransitionLabel(definition.id, definition.label) };
}

/** Curated transitions in display order, and every registered transition (curated included). */
export function transitionCatalog(): {
	curated: TransitionDefinition[];
	all: TransitionDefinition[];
} {
	registerBuiltinTransitions();
	const curated = CURATED_TRANSITION_IDS.flatMap((id) => {
		const definition = transitionRegistry.getDefinition(id);
		return definition ? [localized(definition)] : [];
	});
	return { curated, all: transitionRegistry.getDefinitions().map(localized) };
}
