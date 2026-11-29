<script lang="ts">
	import { keepMenuContentId } from '../menu-content-id.svelte.js';
	import { menuSubContentClass, submenuSide } from '../menu-styles.js';
	import { cn } from '../../utils.js';
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';

	const uid = $props.id();
	let {
		ref = $bindable(null),
		id = `menu-content-${uid}`,
		class: className,
		collisionPadding = 8,
		sticky = 'always',
		side = submenuSide(),
		...restProps
	}: ContextMenuPrimitive.SubContentProps = $props();
</script>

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
