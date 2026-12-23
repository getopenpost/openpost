<!-- Says why a ghost is where it is, beside the one that has the pointer or the focus. -->
<script lang="ts">
	import type { CalendarItem } from './calendar-item.ts';

	let { item, anchor }: { item: CalendarItem; anchor: HTMLElement } = $props();

	const EDGE = 8;
	let width = $state(0);
	const box = $derived.by(() => {
		void item;
		return anchor.getBoundingClientRect();
	});
	const left = $derived(
		Math.min(Math.max(EDGE, box.left + box.width / 2 - width / 2), window.innerWidth - width - EDGE)
	);
</script>

<div
	bind:clientWidth={width}
	class="hint"
	class:invisible={!width}
	style:left={`${left}px`}
	style:top={`${box.top - 6}px`}
	aria-hidden="true"
>
	{item.plan?.problem || item.plan?.reason}
</div>

<style>
	.hint {
		position: fixed;
		z-index: 50;
		max-width: min(20rem, calc(100vw - 1rem));
		width: max-content;
		border-radius: var(--radius-md);
		background: var(--foreground);
		padding: 0.25rem 0.5rem;
		color: var(--background);
		font-size: 0.8125rem;
		line-height: 1.125rem;
		pointer-events: none;
		transform: translateY(-100%);
	}
</style>
