<script lang="ts">
	import { buttonVariants } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import ReorderList from '@openpost/web/lib/components/reorder-list.svelte';

	let pictures = $state.raw([
		{ key: 'linocut', name: 'Harbor linocut' },
		{ key: 'cup', name: 'Green cup' },
		{ key: 'shelf', name: 'Drying shelf' }
	]);
</script>

<ReorderList
	items={pictures}
	scope="print-sale"
	label="Pictures"
	itemName={({ name }) => name}
	onReorder={(next) => (pictures = next)}
>
	{#snippet item({ key, name }, index, handle)}
		<div class="flex items-center gap-3 p-2">
			<button
				{...handle}
				type="button"
				class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
				aria-label="Move {name}"
			>
				<ThemeIcon role="drag" />
			</button>
			<img src="/samples/{key}.webp" alt="" class="size-10 rounded-md object-cover" />
			<span class="min-w-0 flex-1 truncate text-sm">{name}</span>
			<span class="text-sm text-muted-foreground tabular-nums">{index + 1}</span>
		</div>
	{/snippet}
</ReorderList>
