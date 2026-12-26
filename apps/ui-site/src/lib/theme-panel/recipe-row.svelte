<script lang="ts">
	import { applyThemeRecipe } from '@openpost/ui/themes/recolor';
	import type { ThemeManifest } from '@openpost/ui/themes/contracts';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import { worn } from '#lib/theme/worn.svelte.ts';
	import Pick from './pick.svelte';
	import type { Look } from './recipes.ts';
	import Row from './row.svelte';
	import { shadowOf, withShadow } from './scheme.ts';

	let { look }: { look: Look } = $props();
	const scheme = $derived(draft.theme.schemes[worn.scheme]!);
	/** Parts that differ show as mixed until one look is picked for all of them. */
	const value = $derived.by(() => {
		const [first, ...rest] = look.recipes.map((recipe) =>
			look.options.find(
				({ id, also }) =>
					id === scheme.components[recipe] || also?.includes(scheme.components[recipe])
			)
		);
		return rest.every((option) => option === first) ? first?.id : undefined;
	});
	let refused = $state(false);
	/** A look that is all shadow needs the theme to have one. */
	const unlit = (id: string) =>
		(id === 'lifted' && scheme.elevation.card === 'none') ||
		(id === 'elevated' && scheme.elevation.popover === 'none');

	function choose(id: string) {
		let next: ThemeManifest | undefined = draft.theme;
		for (const recipe of look.recipes) {
			// SAFETY: `looks.test.ts` proves that every look here is one its parts have.
			next = next && applyThemeRecipe(next, recipe, id as never);
		}
		if (next && unlit(id)) next = withShadow(next, shadowOf(scheme) === 'deep' ? 'deep' : 'soft');
		refused = !draft.change(next);
	}
</script>

<Row label={look.label} note={refused ? 'These colors cannot carry that look.' : undefined}>
	<Pick label={look.label} {value} options={look.options} onchoose={choose} />
</Row>
