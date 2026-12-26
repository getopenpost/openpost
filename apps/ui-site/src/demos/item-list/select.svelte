<script lang="ts">
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import ItemList from '@openpost/web/lib/components/item-list.svelte';
	import ItemRow from '@openpost/web/lib/components/item-row.svelte';

	const pictures = [
		{ name: 'Harbor linocut', file: 'linocut.webp', size: '148 KB' },
		{ name: 'Green cup', file: 'cup.webp', size: '92 KB' },
		{ name: 'Drying shelf', file: 'shelf.webp', size: '61 KB' }
	];
	let chosen = $state(['cup.webp']);

	const toggle = (file: string) =>
		(chosen = chosen.includes(file) ? chosen.filter((one) => one !== file) : [...chosen, file]);
</script>

<p class="mb-2 text-sm text-muted-foreground" role="status">{chosen.length} selected</p>
<ItemList aria-label="Pictures">
	{#each pictures as { name, file, size } (file)}
		{@const selected = chosen.includes(file)}
		<ItemRow {selected} onclick={() => toggle(file)}>
			{#snippet leading()}
				<Checkbox checked={selected} onCheckedChange={() => toggle(file)} aria-label={name} />
				<img src="/samples/{file}" alt="" class="ms-3 size-10 rounded-md object-cover" />
			{/snippet}
			{#snippet title()}<span class="truncate">{name}</span>{/snippet}
			{#snippet trailing()}{size}{/snippet}
		</ItemRow>
	{/each}
</ItemList>
