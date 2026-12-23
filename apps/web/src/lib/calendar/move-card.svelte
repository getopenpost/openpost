<script lang="ts">
	import type { CalendarDrag } from './calendar-drag.svelte.ts';
	import PostChip from './post-chip.svelte';

	/** The post in hand. `CalendarDrag` writes its position; nothing here lags behind the pointer. */
	let { drag, time }: { drag: CalendarDrag; time: string } = $props();
</script>

{#if drag.card}
	<div
		bind:this={drag.cardElement}
		class="card"
		class:down={!drag.item}
		style:width={`${drag.card.width}px`}
		data-calendar-move-card
		aria-hidden="true"
	>
		<PostChip item={drag.card.item} variant="card" time={drag.target?.label ?? time} />
	</div>
{/if}

<style>
	.card {
		position: fixed;
		inset-block-start: 0;
		left: 0;
		z-index: 100;
		height: 2.625rem;
		border-radius: var(--radius-md);
		background: var(--card);
		box-shadow:
			0 12px 28px -10px rgb(0 0 0 / 0.32),
			0 3px 8px -3px rgb(0 0 0 / 0.18);
		pointer-events: none;
		transition: box-shadow 160ms ease-out;
		will-change: transform;
	}
	.card.down,
	.card:not(.down) {
		@starting-style {
			box-shadow: 0 0 0 0 transparent;
		}
	}
	.card.down {
		box-shadow: 0 0 0 0 transparent;
	}
</style>
