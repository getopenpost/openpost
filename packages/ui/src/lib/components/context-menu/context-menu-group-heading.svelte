<script lang="ts">
	import { menuGroupHeadingClass } from '../menu-styles.js';
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';
	import type { ComponentProps } from 'svelte';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: ComponentProps<typeof ContextMenuPrimitive.GroupHeading> = $props();
</script>

<ContextMenuPrimitive.GroupHeading
	bind:ref
	data-slot="context-menu-group-heading"
	class={cn(menuGroupHeadingClass, className)}
	{...restProps}
/>
