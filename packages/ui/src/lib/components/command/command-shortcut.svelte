<script lang="ts">
	import { cn, type WithElementRef } from '../../utils.js';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLSpanElement>> = $props();
</script>

<span
	bind:this={ref}
	dir="ltr"
	data-slot="command-shortcut"
	class={cn(
		'ms-auto text-[0.625rem] tracking-widest text-muted-foreground group-data-selected/command-item:text-foreground',
		className
	)}
	{...restProps}
>
	{@render children?.()}
</span>
