<script lang="ts">
	import { keepMenuContentId } from '../menu-content-id.svelte.js';
	import { menuSheetContentClass } from '../menu-styles.js';
	import { preserveOpeningFocus } from '../opening-focus';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import DropdownMenuPortal from './dropdown-menu-portal.svelte';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import type { ComponentProps } from 'svelte';

	// A dropdown menu laid out as a bottom sheet for phones. It keeps menu semantics,
	// typeahead and keyboard handling; a scrim marks the page as inactive behind it.
	const uid = $props.id();
	let {
		ref = $bindable(null),
		id = `menu-content-${uid}`,
		portalProps,
		onOpenAutoFocus,
		onCloseAutoFocus,
		class: className,
		...restProps
	}: DropdownMenuPrimitive.ContentStaticProps & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DropdownMenuPortal>>;
	} = $props();

	keepMenuContentId(
		() => ref,
		() => id
	);

	// Touch opens menus on pointerup, and the sheet then covers the trigger, so the same tap's
	// click lands on a row. A click only counts once a press has started inside the sheet.
	let pressedInside = false;

	function handleOpenAutoFocus(event: Event) {
		pressedInside = false;
		preserveOpeningFocus(event, () => ref, onOpenAutoFocus);
	}

	// Mouse and pen open on press. If the sheet covers the trigger, Bits
	// can convert the release on a row into a synthetic keyboard-style click.
	function ignoreOpeningRelease(event: PointerEvent) {
		if (!pressedInside) event.stopPropagation();
	}

	function ignoreOpeningClick(event: MouseEvent) {
		if (event.detail === 0 || pressedInside) return;
		event.preventDefault();
		event.stopPropagation();
	}
</script>

<DropdownMenuPortal {...portalProps}>
	<!-- The portal stays mounted while the menu is closed, so the scrim shows only beside open content. -->
	<div
		aria-hidden="true"
		data-slot="dropdown-menu-sheet-scrim"
		class="fixed inset-0 z-50 hidden bg-black/40 animate-in fade-in-0 [&:has(+[data-state=open])]:block"
	></div>
	<DropdownMenuPrimitive.ContentStatic
		bind:ref
		{id}
		data-slot="dropdown-menu-content"
		data-layout="sheet"
		onOpenAutoFocus={handleOpenAutoFocus}
		onCloseAutoFocus={(event) => {
			pressedInside = false;
			onCloseAutoFocus?.(event);
		}}
		onpointerdowncapture={() => (pressedInside = true)}
		onpointerupcapture={ignoreOpeningRelease}
		onclickcapture={ignoreOpeningClick}
		class={cn(menuSheetContentClass, className)}
		{...restProps}
	/>
</DropdownMenuPortal>
