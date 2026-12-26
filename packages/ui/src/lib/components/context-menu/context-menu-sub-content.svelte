<script lang="ts">
	import { menuSubContentClass, submenuSide } from '../menu-styles.js';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';
	import type { ComponentProps } from 'svelte';
	import ContextMenuPortal from './context-menu-portal.svelte';

	const uid = $props.id();
	let {
		ref = $bindable(null),
		id = `menu-content-${uid}`,
		class: className,
		collisionPadding = 8,
		sticky = 'always',
		side = submenuSide(),
		portalProps,
		...restProps
	}: ContextMenuPrimitive.SubContentProps & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof ContextMenuPortal>>;
	} = $props();
</script>

<!-- Outside its parent menu, which scrolls and would cut it off. -->
<ContextMenuPortal {...portalProps}>
	<ContextMenuPrimitive.SubContent
		bind:ref
		{id}
		{collisionPadding}
		{sticky}
		{side}
		data-slot="context-menu-sub-content"
		class={cn(menuSubContentClass.context, className)}
		{...restProps}
	/>
</ContextMenuPortal>
