import { expect, test } from 'bun:test';
import { THEME_COMPONENT_RECIPE_OPTIONS } from '@openpost/ui/themes/contracts';
import { LOOKS } from '../src/lib/theme-panel/recipes.ts';

test('each row offers looks its parts have, and shows one for any theme', () => {
	expect(LOOKS.length).toBeGreaterThan(0);
	for (const { label, recipes, options } of LOOKS) {
		const shown = options.flatMap(({ id, also }) => [id, ...(also ?? [])]).sort();
		for (const recipe of recipes)
			expect({ label, recipe, looks: shown }).toEqual({
				label,
				recipe,
				looks: [...THEME_COMPONENT_RECIPE_OPTIONS[recipe]].sort()
			});
	}
});
