<script lang="ts">
	import { menuShortcutClass } from '../menu-styles.js';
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
	data-slot="context-menu-shortcut"
	class={cn(menuShortcutClass, 'group-focus/context-menu-item:text-accent-foreground', className)}
	{...restProps}
>
	{@render children?.()}
</span>
