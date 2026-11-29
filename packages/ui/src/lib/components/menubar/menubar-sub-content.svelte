<script lang="ts">
	import { keepMenuContentId } from '../menu-content-id.svelte.js';
	import { menuSubContentClass, submenuSide } from '../menu-styles.js';
	import { Menubar as MenubarPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';

	const uid = $props.id();
	let {
		ref = $bindable(null),
		id = `menu-content-${uid}`,
		class: className,
		collisionPadding = 8,
		sticky = 'always',
		side = submenuSide(),
		...restProps
	}: MenubarPrimitive.SubContentProps = $props();
</script>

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
