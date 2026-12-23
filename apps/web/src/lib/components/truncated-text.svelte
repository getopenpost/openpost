<!--
	A name on one truncated line. When the text is cut off, hovering shows the full
	text in the shared tooltip; when it fits, nothing opens, so the tooltip never
	repeats what is already on screen. The text is not a tab stop: put it inside the
	control that owns it, which carries the accessible name.
-->
<script lang="ts">
	import * as Tooltip from '@openpost/ui/components/tooltip';
	import { cn } from '#lib/utils.ts';
	import type { Tooltip as TooltipPrimitive } from 'bits-ui';

	type TriggerProps = Parameters<NonNullable<TooltipPrimitive.TriggerProps['child']>>[0]['props'];

	let {
		text,
		as = 'span',
		class: className = '',
		side = 'top',
		dir = 'auto'
	}: {
		text: string;
		as?: 'span' | 'p' | 'div' | 'h2' | 'h3';
		class?: string;
		side?: 'top' | 'bottom' | 'left' | 'right';
		dir?: 'auto' | 'ltr' | 'rtl';
	} = $props();

	let element = $state<HTMLElement | null>(null);
	let open = $state(false);

	// The trigger props suit a button; plain text keeps out of the tab order and takes no
	// button attributes.
	function textProps(props: TriggerProps) {
		const rest: Partial<TriggerProps> & { type?: string } = { ...props };
		delete rest.tabindex;
		delete rest.disabled;
		delete rest.type;
		return rest;
	}

	// Compare the text's own width with the box: scrollWidth rounds to whole pixels and
	// misses a name that is cut by less than one.
	function isTruncated() {
		if (!element) return false;
		const range = document.createRange();
		range.selectNodeContents(element);
		return range.getBoundingClientRect().width - element.clientWidth > 0.5;
	}
</script>

<Tooltip.Root bind:open={() => open, (value) => (open = value && isTruncated())}>
	<Tooltip.Trigger>
		{#snippet child({ props })}
			<svelte:element
				this={as}
				{...textProps(props)}
				bind:this={element}
				{dir}
				class={cn('block min-w-0 truncate text-ui-start', className)}>{text}</svelte:element
			>
		{/snippet}
	</Tooltip.Trigger>
	<Tooltip.Content {side} class="max-w-80 break-words">{text}</Tooltip.Content>
</Tooltip.Root>
