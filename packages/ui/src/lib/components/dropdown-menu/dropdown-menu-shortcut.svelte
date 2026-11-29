<script lang="ts">
	import { menuShortcutClass } from '../menu-styles.js';
	import type { HTMLAttributes } from 'svelte/elements';
	import { cn, type WithElementRef } from '../../utils.js';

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
	data-slot="dropdown-menu-shortcut"
	class={cn(menuShortcutClass, 'group-focus/dropdown-menu-item:text-accent-foreground', className)}
	{...restProps}
>
	{@render children?.()}
</span>
