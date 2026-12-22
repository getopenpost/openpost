<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';
	import { cn, type WithElementRef } from '../../utils.js';

	/**
	 * The window at the top of a dialog that shows what the dialog is about: the thing being made,
	 * joined, moved or removed. It redraws as the form below it changes and is decorative, so every
	 * fact in it must also exist as text or a control. It goes away on short screens and with very
	 * large text, where the form and its buttons need the room.
	 */
	let {
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> = $props();
</script>

<div
	bind:this={ref}
	data-slot="dialog-stage"
	aria-hidden="true"
	class={cn(
		'relative -mx-(--dialog-padding) -mt-(--dialog-padding) grid h-[clamp(0px,(100dvh-34rem)*99,8rem)] shrink-0 place-items-center overflow-hidden rounded-t-[inherit] bg-background shadow-[inset_0_-1px_var(--border)] select-none',
		className
	)}
	{...restProps}
>
	{@render children?.()}
</div>
