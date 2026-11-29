<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Tooltip as TooltipPrimitive } from 'bits-ui';
	import { Tip } from '$lib/components/ui/tooltip';

	type TriggerProps = Parameters<NonNullable<TooltipPrimitive.TriggerProps['child']>>[0]['props'];

	/** Name and shortcut for an icon-only control; the shared Tip with the editor's defaults. */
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

<Tip {label} {shortcut} {side} {trigger} />
