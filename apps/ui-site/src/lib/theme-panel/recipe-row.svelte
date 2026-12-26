<script lang="ts">
	import { applyThemeRecipe } from '@openpost/ui/themes/recolor';
	import type { ThemeComponentRecipes } from '@openpost/ui/themes/contracts';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import { worn } from '#lib/theme/worn.svelte.ts';
	import Pick from './pick.svelte';
	import type { Recipe } from './recipes.ts';
	import Row from './row.svelte';

	let { row }: { row: Recipe } = $props();
	const value = $derived(draft.theme.schemes[worn.scheme]!.components[row.recipe]);
	let refused = $state(false);

	function choose(id: string) {
		const next = id as ThemeComponentRecipes[typeof row.recipe];
		refused = !draft.change(applyThemeRecipe(draft.theme, row.recipe, next));
	}
</script>

<Row label={row.label} note={refused ? 'These colors cannot carry that look.' : undefined}>
	<Pick label={row.label} {value} options={row.options} onchoose={choose} />
</Row>
