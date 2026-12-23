<script lang="ts" module>
	export type Side = 'top' | 'right' | 'bottom' | 'left';
</script>

<script lang="ts">
	import { Dialog as SheetPrimitive } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import SheetPortal from './sheet-portal.svelte';
	import SheetOverlay from './sheet-overlay.svelte';
	import { Button } from '../button/index.js';
	import { ThemeIcon } from '../../themes/icons/index.js';
	import { cn, type WithoutChildrenOrChild } from '../../utils.js';
	import type { ComponentProps } from 'svelte';
	import DragHandle from '../drag-handle.svelte';
	import { getLayerDismiss } from '../layer-context.js';
	import { dragToDismiss } from '../panel/drag.js';
	import { getUiMessages } from '../../messages.js';
	const m = getUiMessages();

	let {
		ref = $bindable(null),
		class: className,
		side = 'right',
		showCloseButton = true,
		modal = true,
		portalProps,
		children,
		...restProps
	}: WithoutChildrenOrChild<SheetPrimitive.ContentProps> & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof SheetPortal>>;
		side?: Side;
		showCloseButton?: boolean;
		modal?: boolean;
		children: Snippet;
	} = $props();

	let overlay = $state<HTMLElement | null>(null);
	const drag = dragToDismiss({
		enabled: () => side === 'bottom',
		overlay: () => overlay,
		requestClose: getLayerDismiss()
	});
</script>

<SheetPortal {...portalProps}>
	{#if modal}<SheetOverlay bind:ref={overlay} />{/if}
	<SheetPrimitive.Content
		bind:ref
		data-slot="sheet-content"
		data-side={side}
		class={cn(
			'fixed z-50 flex flex-col bg-background bg-clip-padding text-xs/relaxed shadow-lg data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=left]:inset-y-0 data-[side=left]:start-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-e data-[side=right]:inset-y-0 data-[side=right]:end-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-s data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm data-[side=left]:data-open:slide-in-from-start-10 data-[side=right]:data-open:slide-in-from-end-10 data-[side=top]:data-open:slide-in-from-top-10 data-[side=left]:data-closed:slide-out-to-start-10 data-[side=right]:data-closed:slide-out-to-end-10 data-[side=top]:data-closed:slide-out-to-top-10',
			// A bottom sheet follows the finger, so it moves with transitions, never keyframes.
			side === 'bottom'
				? 'transition-[opacity,transform] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)] data-closed:pointer-events-none! data-closed:duration-200 *:data-[slot=sheet-header]:touch-none *:data-[slot=sheet-header]:select-none motion-safe:starting:transform-[translateY(100%)] motion-safe:data-closed:transform-[translateY(100%)] motion-reduce:starting:opacity-0 motion-reduce:data-closed:opacity-0'
				: 'transition duration-200 ease-in-out data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0',
			className
		)}
		trapFocus={modal}
		preventScroll={modal}
		interactOutsideBehavior={modal ? 'close' : 'ignore'}
		{...restProps}
	>
		{#snippet child({ props })}
			<div {...props} {@attach drag}>
				{#if side === 'bottom'}<DragHandle />{/if}
				{@render children?.()}
		{#if showCloseButton}
			<SheetPrimitive.Close data-slot="sheet-close">
				{#snippet child({ props })}
					<Button
						variant="ghost"
						class="absolute top-4 end-4 min-h-11 min-w-11 sm:min-h-8 sm:min-w-8"
						size="icon-sm"
						{...props}
					>
						<ThemeIcon role="close" />
						<span class="sr-only">{m.common_close()}</span>
					</Button>
				{/snippet}
			</SheetPrimitive.Close>
		{/if}
			</div>
		{/snippet}
	</SheetPrimitive.Content>
</SheetPortal>
