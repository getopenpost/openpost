<script lang="ts">
	import ReorderList from './reorder-list.svelte';
	import { buttonVariants } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	let {
		items,
		onReorder,
		scope = 'workspace-1'
	}: {
		items: { key: string; name: string; height?: number }[];
		onReorder: (items: { key: string; name: string; height?: number }[]) => void;
		scope?: string;
	} = $props();
</script>

<ReorderList {items} {onReorder} {scope} label="Posts">
	{#snippet item(entry, index, handle)}
		<div
			class="flex min-h-20 items-center gap-2 border-b p-3"
			style:min-height={entry.height ? `${entry.height}px` : undefined}
		>
			<button
				{...handle}
				class={buttonVariants({ variant: 'outline' })}
				aria-label={`Move ${entry.name}`}>Move</button
			><Input aria-label={entry.name} value={entry.name} /><span>{index + 1}</span>
		</div>
	{/snippet}
</ReorderList>
