<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { applyThemeStyle, themeStyle } from '@openpost/ui/themes/builder';
	import { BUILT_IN_STYLES } from '@openpost/ui/themes/builtins/styles';
	import { draft } from '#lib/theme/draft.svelte.ts';

	const style = $derived(themeStyle(draft.theme));
</script>

<div class="flex flex-col gap-2 p-4">
	{#each BUILT_IN_STYLES as option (option.id)}
		<Button
			variant={style === option.id ? 'default' : 'outline'}
			onclick={() => draft.change(applyThemeStyle(draft.theme, option.id))}>{option.name}</Button
		>
	{/each}
	<Button variant="ghost" disabled={!draft.canUndo} onclick={() => draft.undo()}>Undo</Button>
</div>
