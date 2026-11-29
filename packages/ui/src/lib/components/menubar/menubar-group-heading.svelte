<script lang="ts">
	import { menuGroupHeadingClass } from '../menu-styles.js';
	import { cn } from '../../utils.js';
	import { Menubar as MenubarPrimitive } from 'bits-ui';
	import type { ComponentProps } from 'svelte';

	let {
		ref = $bindable(null),
		inset,
		class: className,
		...restProps
	}: ComponentProps<typeof MenubarPrimitive.GroupHeading> & {
		inset?: boolean;
	} = $props();
</script>

<MenubarPrimitive.GroupHeading
	bind:ref
	data-slot="menubar-group-heading"
	data-inset={inset}
	class={cn(menuGroupHeadingClass, className)}
	{...restProps}
/>
