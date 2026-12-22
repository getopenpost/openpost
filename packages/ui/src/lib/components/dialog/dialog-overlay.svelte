<script lang="ts">
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import { cn } from '../../utils.js';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: DialogPrimitive.OverlayProps = $props();
</script>

<DialogPrimitive.Overlay
	bind:ref
	data-slot="dialog-overlay"
	class={cn(
		'fixed inset-0 isolate z-50 bg-black/60 transition-opacity duration-(--theme-motion-entry-duration) ease-(--theme-easing) starting:opacity-0 data-closed:pointer-events-none! data-closed:opacity-0 data-closed:duration-(--theme-duration-fast)',
		className
	)}
	{...restProps}
/>
