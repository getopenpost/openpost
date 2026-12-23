<script lang="ts">
	import { Dialog as SheetPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: SheetPrimitive.OverlayProps = $props();
</script>

<SheetPrimitive.Overlay
	bind:ref
	data-slot="sheet-overlay"
	class={cn('fixed inset-0 z-50 bg-black/50 transition-opacity duration-(--theme-motion-entry-duration) ease-(--theme-easing) data-closed:pointer-events-none! data-closed:opacity-0 data-closed:duration-(--theme-motion-exit-duration) sm:bg-black/20 sm:dark:bg-black/30 starting:opacity-0', className)}
	{...restProps}
/>
