<script lang="ts">
	import { keepMenuContentId } from '../menu-content-id.svelte.js';
	import { menuContentClass } from '../menu-styles.js';
	import { preserveOpeningFocus } from '../opening-focus';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import DropdownMenuPortal from './dropdown-menu-portal.svelte';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import type { ComponentProps } from 'svelte';

	const uid = $props.id();
	let {
		ref = $bindable(null),
		id = `menu-content-${uid}`,
		sideOffset = 4,
		collisionPadding = 8,
		align = 'start',
		preventScroll = false,
		portalProps,
		onOpenAutoFocus,
		class: className,
		...restProps
	}: DropdownMenuPrimitive.ContentProps & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DropdownMenuPortal>>;
	} = $props();

	keepMenuContentId(() => ref, () => id);

	function handleOpenAutoFocus(event: Event) {
		preserveOpeningFocus(event, () => ref, onOpenAutoFocus);
	}
</script>

<DropdownMenuPortal {...portalProps}>
	<DropdownMenuPrimitive.Content
		bind:ref
		{id}
		data-slot="dropdown-menu-content"
		{sideOffset}
		{collisionPadding}
		{align}
		{preventScroll}
		onOpenAutoFocus={handleOpenAutoFocus}
		class={cn(menuContentClass.dropdown, className)}
		{...restProps}
	/>
</DropdownMenuPortal>
