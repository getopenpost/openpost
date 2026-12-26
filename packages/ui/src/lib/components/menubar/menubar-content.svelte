<script lang="ts">
	import { keepMenuContentId } from '../menu-content-id.svelte.js';
	import { menuContentClass } from '../menu-styles.js';
	import { Menubar as MenubarPrimitive } from 'bits-ui';
	import MenubarPortal from './menubar-portal.svelte';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import type { ComponentProps } from 'svelte';

	const uid = $props.id();
	let {
		ref = $bindable(null),
		id = `menu-content-${uid}`,
		class: className,
		sideOffset = 8,
		alignOffset = -4,
		align = 'start',
		side = 'bottom',
		collisionPadding = 8,
		portalProps,
		onOpenAutoFocus,
		onCloseAutoFocus,
		...restProps
	}: MenubarPrimitive.ContentProps & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof MenubarPortal>>;
	} = $props();

	keepMenuContentId(() => ref, () => id);

	// Bits only moves the menubar's roving tab stop when a menu opens from the
	// keyboard, so a menu opened by pointer returned focus to the first trigger.
	// Remember the trigger that owns this content and return focus to it.
	let owningTrigger: HTMLElement | null = null;

	function handleOpenAutoFocus(event: Event) {
		onOpenAutoFocus?.(event);
		const id = ref?.id;
		owningTrigger = id
			? (ref?.ownerDocument.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(id)}"]`) ?? null)
			: null;
	}

	function handleCloseAutoFocus(event: Event) {
		onCloseAutoFocus?.(event);
		if (event.defaultPrevented || !owningTrigger?.isConnected) return;
		// Moving to a neighbouring menu already placed focus; leave it there.
		const active = owningTrigger.ownerDocument.activeElement;
		const focusLeftMenu =
			active &&
			active !== owningTrigger.ownerDocument.body &&
			!ref?.contains(active) &&
			!active.closest('[data-slot="menubar-sub-content"]');
		if (focusLeftMenu) return;
		event.preventDefault();
		owningTrigger.focus();
	}
</script>

<MenubarPortal {...portalProps}>
	<MenubarPrimitive.Content
		bind:ref
		{id}
		data-slot="menubar-content"
		{align}
		{alignOffset}
		{side}
		{sideOffset}
		{collisionPadding}
		onOpenAutoFocus={handleOpenAutoFocus}
		onCloseAutoFocus={handleCloseAutoFocus}
		class={cn(menuContentClass.menubar, className)}
		{...restProps}
	/>
</MenubarPortal>
