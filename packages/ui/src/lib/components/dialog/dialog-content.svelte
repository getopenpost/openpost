<script lang="ts" module>
	export type DialogMobileLayout = 'center' | 'fullscreen' | 'sheet';
</script>

<script lang="ts">
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import { preserveOpeningFocus } from '../opening-focus';
	import DialogPortal from './dialog-portal.svelte';
	import type { Snippet } from 'svelte';
	import DialogOverlay from './dialog-overlay.svelte';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import type { ComponentProps } from 'svelte';
	import { Button } from '../button/index.js';
	import { getUiMessages } from '../../messages.js';
	const m = getUiMessages();
	import { ThemeIcon } from '../../themes/icons/index.js';

	let {
		ref = $bindable(null),
		class: className,
		portalProps,
		overlayProps,
		children,
		showCloseButton = true,
		onOpenAutoFocus,
		trapFocus = true,
		mobileLayout = 'center',
		...restProps
	}: WithoutChildrenOrChild<DialogPrimitive.ContentProps> & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DialogPortal>>;
		overlayProps?: ComponentProps<typeof DialogOverlay>;
		children: Snippet;
		showCloseButton?: boolean;
		/**
		 * How the dialog sits below the `sm` breakpoint. `center` floats a card, `fullscreen`
		 * fills the screen (tasks with a footer), `sheet` rises from the bottom edge (pickers
		 * and short forms). From `sm` up every layout is a centred card.
		 */
		mobileLayout?: DialogMobileLayout;
	} = $props();

	// Horizontal centring uses `inset-x-0 mx-auto` so it is direction-safe and a call site's
	// width classes never have to undo a translate. Vertical placement is per layout.
	const mobileLayouts = {
		center: 'top-1/2 max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] -translate-y-1/2 rounded-xl',
		fullscreen:
			'top-0 h-dvh max-h-dvh max-w-none rounded-none sm:top-1/2 sm:h-auto sm:max-h-[calc(100dvh-2rem)] sm:-translate-y-1/2 sm:rounded-xl',
		sheet:
			'top-auto bottom-0 max-h-[calc(100dvh-0.75rem)] max-w-none rounded-t-xl rounded-b-none sm:top-1/2 sm:bottom-auto sm:max-h-[calc(100dvh-2rem)] sm:-translate-y-1/2 sm:rounded-xl'
	} satisfies Record<DialogMobileLayout, string>;

	function handleOpenAutoFocus(event: Event) {
		preserveOpeningFocus(event, () => ref, onOpenAutoFocus, { trapFocus });
	}
</script>

<DialogPortal {...portalProps}>
	<DialogOverlay {...overlayProps} />
	<DialogPrimitive.Content
		bind:ref
		{trapFocus}
		data-slot="dialog-content"
		onOpenAutoFocus={handleOpenAutoFocus}
		class={cn(
			'fixed inset-x-0 z-50 mx-auto grid w-full gap-4 overflow-y-auto overscroll-contain bg-background p-(--dialog-padding) text-xs/relaxed ring-1 ring-foreground/10 outline-none',
			'transition-[opacity,transform] duration-(--theme-motion-entry-duration) ease-(--theme-motion-entry-easing) starting:opacity-0 data-closed:pointer-events-none! data-closed:opacity-0 data-closed:duration-(--theme-duration-fast)',
			'motion-safe:starting:transform-(--dialog-transform) motion-safe:data-closed:transform-(--dialog-transform)',
			'[--dialog-padding:1rem] [--dialog-transform:translateY(0.5rem)_scale(0.97)]',
			mobileLayout !== 'center' && 'max-sm:[--dialog-transform:translateY(10%)]',
			mobileLayouts[mobileLayout],
			'sm:max-w-sm',
			className
		)}
		{...restProps}
	>
		{#snippet child({ props })}
			<div {...props} data-has-close={showCloseButton || undefined}>
				{@render children?.()}
				{#if showCloseButton}
					<DialogPrimitive.Close data-slot="dialog-close">
						{#snippet child({ props })}
							<Button
								variant="ghost"
								class="absolute end-2 top-2 min-h-11 min-w-11 sm:min-h-8 sm:min-w-8"
								size="icon-sm"
								{...props}
							>
								<ThemeIcon role="close" />
								<span class="sr-only">{m.common_close()}</span>
							</Button>
						{/snippet}
					</DialogPrimitive.Close>
				{/if}
			</div>
		{/snippet}
	</DialogPrimitive.Content>
</DialogPortal>
