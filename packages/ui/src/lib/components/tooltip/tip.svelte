<!--
	The one tooltip for a control: its name, an optional short explanation and its
	shortcut. Use it on icon-only buttons, truncated names, status glyphs, disabled
	controls (say why) and options whose label needs a sentence of context. The
	trigger snippet receives the props to spread onto the control.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Tooltip as TooltipPrimitive } from 'bits-ui';
	import Root from './tooltip.svelte';
	import Trigger from './tooltip-trigger.svelte';
	import Content from './tooltip-content.svelte';

	type TriggerProps = Parameters<NonNullable<TooltipPrimitive.TriggerProps['child']>>[0]['props'];

	let {
		label,
		hint = '',
		shortcut = '',
		side = 'bottom',
		disabled = false,
		trigger
	}: {
		/** What the control is or does, as its name. */
		label: string;
		/** One short sentence of context, shown under the name. */
		hint?: string;
		/** Formatted shortcut, such as ⌘K. */
		shortcut?: string;
		side?: 'top' | 'bottom' | 'left' | 'right';
		/** Render the control without a tooltip. Toggling it re-creates the control; for a
		 *  tooltip that only sometimes has something to say, pass an empty `label` instead. */
		disabled?: boolean;
		trigger: Snippet<[TriggerProps]>;
	} = $props();

	let open = $state(false);

	// Omitted, not set to undefined: a spread undefined would still erase the control's own
	// data-slot, which theme recipes select on.
	function controlProps(props: TriggerProps): TriggerProps {
		const { 'data-slot': _slot, ...rest } = props as TriggerProps & { 'data-slot'?: string };
		return rest;
	}
</script>

{#if disabled}
	{@render trigger({} as TriggerProps)}
{:else}
	<!-- An empty label keeps the trigger mounted and only stops the tooltip from opening, so a
	     reason that comes and goes never re-creates the control or drops its focus. -->
	<Root bind:open={() => open && !!label, (value) => (open = value && !!label)}>
		<Trigger>
			{#snippet child({ props })}
				{@render trigger(controlProps(props))}
			{/snippet}
		</Trigger>
		<Content {side} class={hint ? 'max-w-64 flex-col items-start gap-0.5' : undefined}>
			<span class="flex items-center gap-1.5">
				<span>{label}</span>
				{#if shortcut}<span class="text-background/70 tabular-nums">{shortcut}</span>{/if}
			</span>
			{#if hint}<span class="text-background/75">{hint}</span>{/if}
		</Content>
	</Root>
{/if}
