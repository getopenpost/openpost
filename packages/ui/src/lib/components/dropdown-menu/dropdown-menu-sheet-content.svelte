<script lang="ts">
	import { keepMenuContentId } from '../menu-content-id.svelte.js';
	import { closeOnBack } from '../../back-to-close.svelte.js';
	import DragHandle from '../drag-handle.svelte';
	import { getLayerContext, getLayerDismiss } from '../layer-context.js';
	import { dragToDismiss } from '../panel/drag.js';
	import { menuSheetContentClass } from '../menu-styles.js';
	import { preserveOpeningFocus } from '../opening-focus';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import DropdownMenuPortal from './dropdown-menu-portal.svelte';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import type { ComponentProps, Snippet } from 'svelte';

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
		children,
		...restProps
	}: WithoutChildrenOrChild<DropdownMenuPrimitive.ContentStaticProps> & {
		children?: Snippet;
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DropdownMenuPortal>>;
	} = $props();

	keepMenuContentId(
		() => ref,
		() => id
	);

	const dismiss = getLayerDismiss();
	const isOpen = getLayerContext();
	closeOnBack(isOpen);

	let scrim = $state<HTMLElement | null>(null);
	const drag = dragToDismiss({ enabled: () => true, overlay: () => scrim, requestClose: dismiss });

	// Bits waits before it listens for the click that ends an outside tap, so a quick tap could
	// miss. The scrim answers its own taps, except the tail of the one that opened the menu.
	let pressedScrim = false;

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
	<!-- The portal stays mounted while the menu is closed, and other open layers can land next to it, so the scrim shows only beside its own open sheet. -->
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<div
		bind:this={scrim}
		aria-hidden="true"
		data-slot="dropdown-menu-sheet-scrim"
		class="pointer-events-none fixed inset-0 z-50 touch-none bg-scrim/67 opacity-0 transition-opacity duration-200 motion-reduce:transition-none [&:has(+[data-layout=sheet][data-state=open])]:pointer-events-auto [&:has(+[data-layout=sheet][data-state=open])]:opacity-100"
		onpointerdown={() => (pressedScrim = true)}
		onclick={() => {
			if (pressedScrim && isOpen()) dismiss();
			pressedScrim = false;
		}}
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
	>
		{#snippet child({ props })}
			<div {...props} {@attach drag}>
				<DragHandle />
				{@render children?.()}
			</div>
		{/snippet}
	</DropdownMenuPrimitive.ContentStatic>
</DropdownMenuPortal>
