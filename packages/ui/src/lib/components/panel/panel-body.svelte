<script lang="ts">
	import type { Attachment } from 'svelte/attachments';
	import type { HTMLAttributes } from 'svelte/elements';
	import { cn, type WithElementRef } from '../../utils.js';

	/** The scrolling part of a panel. A hairline marks an edge only while content is behind it. */
	let {
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> = $props();

	let above = $state(false);
	let below = $state(false);

	const watchEdges: Attachment<HTMLElement> = (scroller) => {
		const read = () => {
			above = scroller.scrollTop > 1;
			below = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 1;
		};
		const size = new ResizeObserver(read);
		size.observe(scroller);
		for (const child of scroller.children) size.observe(child);
		scroller.addEventListener('scroll', read, { passive: true });
		return () => {
			size.disconnect();
			scroller.removeEventListener('scroll', read);
		};
	};
</script>

<div
	data-slot="panel-body"
	data-above={above || undefined}
	data-below={below || undefined}
	class="relative flex min-h-0 flex-auto flex-col before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:z-10 before:h-px before:bg-border before:opacity-0 before:transition-opacity after:pointer-events-none after:absolute after:inset-x-0 after:bottom-0 after:z-10 after:h-px after:bg-border after:opacity-0 after:transition-opacity data-above:before:opacity-100 data-below:after:opacity-100"
>
	<div
		data-slot="panel-scroll"
		class="min-h-0 flex-auto scroll-py-4 overflow-y-auto overscroll-contain"
		{@attach watchEdges}
	>
		<div
			bind:this={ref}
			class={cn('grid min-w-0 gap-4 px-(--panel-padding) pt-1 pb-4', className)}
			{...restProps}
		>
			{@render children?.()}
		</div>
	</div>
</div>
