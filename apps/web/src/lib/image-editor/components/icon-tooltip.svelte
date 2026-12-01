<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Tooltip as TooltipPrimitive } from 'bits-ui';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';

	type TriggerProps = Parameters<NonNullable<TooltipPrimitive.TriggerProps['child']>>[0]['props'];

	/** Name and shortcut for an icon-only control; the shared Tip with the editor's defaults. */
	let {
		label,
		hint = '',
		shortcut = '',
		side = 'bottom',
		trigger
	}: {
		label: string;
		/** One short sentence, such as why the control is unavailable. */
		hint?: string;
		shortcut?: string;
		side?: 'top' | 'bottom' | 'left' | 'right';
		trigger: Snippet<[TriggerProps]>;
	} = $props();
</script>

<Tip {label} {hint} {shortcut} {side} {trigger} />
