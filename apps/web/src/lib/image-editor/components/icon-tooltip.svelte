<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import type { Tooltip as TooltipPrimitive } from 'bits-ui';

	type TriggerProps = Parameters<NonNullable<TooltipPrimitive.TriggerProps['child']>>[0]['props'];

	/**
	 * Name and shortcut for an icon-only control. The trigger snippet receives the tooltip
	 * props to spread onto its button (or onto a nested menu trigger).
	 */
	let {
		label,
		shortcut = '',
		side = 'bottom',
		trigger
	}: {
		label: string;
		shortcut?: string;
		side?: 'top' | 'bottom' | 'left' | 'right';
		trigger: Snippet<[TriggerProps]>;
	} = $props();
</script>

<Tooltip.Root>
	<Tooltip.Trigger>
		{#snippet child({ props })}
			{@render trigger(props)}
		{/snippet}
	</Tooltip.Trigger>
	<Tooltip.Content {side}>
		{label}
		{#if shortcut}<span class="text-background/70 tabular-nums">{shortcut}</span>{/if}
	</Tooltip.Content>
</Tooltip.Root>
