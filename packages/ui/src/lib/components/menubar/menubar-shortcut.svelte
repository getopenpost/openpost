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
	data-slot="menubar-shortcut"
	class={cn(menuShortcutClass, 'group-focus/menubar-item:text-accent-foreground', className)}
	{...restProps}
>
	{@render children?.()}
</span>
