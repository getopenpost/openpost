<script lang="ts">
	import { keepMenuContentId } from '../menu-content-id.svelte.js';
	import { menuSubContentClass, submenuSide } from '../menu-styles.js';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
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
	}: DropdownMenuPrimitive.SubContentProps = $props();
</script>

<DropdownMenuPrimitive.SubContent
	bind:ref
	{id}
	{collisionPadding}
	{sticky}
	{side}
	data-slot="dropdown-menu-sub-content"
	class={cn(menuSubContentClass.dropdown, className)}
	{...restProps}
/>
