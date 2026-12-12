<script lang="ts">
	import type { Column } from '@tanstack/table-core';
	import type { components } from '#lib/api/types.js';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	type InstanceUser = components['schemas']['InstanceUserResponse'];

	interface Props {
		column: Column<InstanceUser, unknown>;
		label: string;
		sortLabel: string;
	}

	let { column, label, sortLabel }: Props = $props();
	const sorted = $derived(column.getIsSorted());
</script>

<Button
	variant="ghost"
	size="xs"
	class="-ms-2 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
	onclick={() => column.toggleSorting(sorted === 'asc')}
	aria-label={sortLabel}
>
	{label}
	{#if sorted === 'asc'}
		<ThemeIcon role="arrow-up" class="size-3" />
	{:else if sorted === 'desc'}
		<ThemeIcon role="arrow-down" class="size-3" />
	{:else}
		<ThemeIcon role="sort" class="size-3" />
	{/if}
</Button>
