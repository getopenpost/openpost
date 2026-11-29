<script lang="ts">
	import { menuLabelClass } from '../menu-styles.js';
	import { cn } from '../../utils.js';
	import { type WithElementRef } from 'bits-ui';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		ref = $bindable(null),
		inset,
		children,
		class: className,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLElement>> & {
		inset?: boolean;
	} = $props();
</script>

<div
	bind:this={ref}
	data-slot="menubar-label"
	data-inset={inset}
	class={cn(menuLabelClass, className)}
	{...restProps}
>
	{@render children?.()}
</div>
