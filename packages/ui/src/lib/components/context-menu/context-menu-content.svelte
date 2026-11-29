<script lang="ts">
	import { keepMenuContentId } from '../menu-content-id.svelte.js';
	import { menuContentClass } from '../menu-styles.js';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import { ContextMenu as ContextMenuPrimitive } from 'bits-ui';
	import type { ComponentProps } from 'svelte';
	import ContextMenuPortal from './context-menu-portal.svelte';

	const uid = $props.id();
	let {
		ref = $bindable(null),
		id = `menu-content-${uid}`,
		sideOffset = 4,
		collisionPadding = 8,
		preventScroll = false,
		portalProps,
		class: className,
		...restProps
	}: ContextMenuPrimitive.ContentProps & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof ContextMenuPortal>>;
	} = $props();

	keepMenuContentId(() => ref, () => id);
</script>

<ContextMenuPortal {...portalProps}>
	<ContextMenuPrimitive.Content
		bind:ref
		{id}
		data-slot="context-menu-content"
		{sideOffset}
		{collisionPadding}
		{preventScroll}
		class={cn(menuContentClass.context, className)}
		{...restProps}
	/>
</ContextMenuPortal>
