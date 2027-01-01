/* Transitions and effects made by hand travel inside the library item that uses them. */
import { UserFacingError } from '#lib/errors.ts';
import { definitionByReference } from '../definitions/project';
import { definitionReference } from '../definitions/types';
import type { LibraryRecipe } from './types';

/** Lets saved items show a picture before they are used; the project's own versions win. */
export async function showDefinitions(recipes: readonly LibraryRecipe[]): Promise<void> {
	const carried = recipes.flatMap((recipe) =>
		recipe.kind === 'transition' || recipe.kind === 'effects' ? (recipe.definitions ?? []) : []
	);
	if (carried.length === 0) return;
	const [{ prepareDefinitions }, { readDefinitions }] = await Promise.all([
		import('../definitions/runtime'),
		import('../definitions/schema')
	]);
	await prepareDefinitions(
		readDefinitions(carried).filter(
			(definition) => !definitionByReference(definitionReference(definition))
		)
	);
}

type Carrier = Extract<LibraryRecipe, { kind: 'transition' | 'effects' }>;

/** Puts an item's own definitions into the open project and points the item at them. */
export async function bringDefinitions<T extends LibraryRecipe>(recipe: T): Promise<T> {
	if (recipe.kind !== 'transition' && recipe.kind !== 'effects') return recipe;
	const carrier: Carrier = recipe;
	if (!carrier.definitions?.length) return recipe;
	const { mergeDefinitions } = await import('../definitions/store.svelte');
	const merged = await mergeDefinitions(carrier.definitions);
	if (!merged.ok) throw new UserFacingError(merged.problems[0]!.message);
	const next = (reference: string) => merged.references.get(reference) ?? reference;
	return carrier.kind === 'transition'
		? { ...recipe, presentation: next(carrier.presentation) }
		: {
				...recipe,
				effects: carrier.effects.map((effect) => ({
					...effect,
					effectId: next(effect.effectId)
				}))
			};
}
