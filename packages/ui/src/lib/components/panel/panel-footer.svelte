<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';
	import { cn, type WithElementRef } from '../../utils.js';

	/**
	 * Always visible under the body. Put the main action last. Start a full-width child, such as an
	 * error notice, with `basis-full`; push a lone action to the start with `me-auto`. Actions share the
	 * row on phones, and wrap when a label would not fit.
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
	data-slot="panel-footer"
	class={cn(
		'flex shrink-0 flex-wrap items-center justify-end gap-2 px-(--panel-padding) pt-3 pb-[max(1rem,env(safe-area-inset-bottom))] group-data-keyboard/panel:pb-3 max-sm:*:flex-1 max-sm:*:min-w-fit! sm:pb-4',
		className
	)}
	{...restProps}
>
	{@render children?.()}
</div>
