<script lang="ts">
	import { menuSubContentClass, submenuSide } from '../menu-styles.js';
	import { Menubar as MenubarPrimitive } from 'bits-ui';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import type { ComponentProps } from 'svelte';
	import MenubarPortal from './menubar-portal.svelte';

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
	}: MenubarPrimitive.SubContentProps & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof MenubarPortal>>;
	} = $props();
</script>

<!-- Outside its parent menu, which scrolls and would cut it off. -->
<MenubarPortal {...portalProps}>
	<MenubarPrimitive.SubContent
		bind:ref
		{id}
		{collisionPadding}
		{sticky}
		{side}
		data-slot="menubar-sub-content"
		class={cn(menuSubContentClass.menubar, className)}
		{...restProps}
	/>
</MenubarPortal>
