<script lang="ts">
	/** A sheet of paper with a sketch of what each file format holds. Rises when its button is on. */
	let { kind }: { kind: 'csv' | 'xlsx' | 'json' } = $props();
</script>

<svg class="sheet" viewBox="0 0 44 54" width="44" height="54" fill="none" aria-hidden="true">
	<path class="paper" d="M4.5 1.5h24l11 11v37a3 3 0 0 1-3 3h-32a3 3 0 0 1-3-3v-45a3 3 0 0 1 3-3Z" />
	<path class="fold" d="M28.5 1.5v8a3 3 0 0 0 3 3h8" />
	{#if kind === 'csv'}
		{#each [22, 29, 36, 43] as y (y)}
			<path class="ink" d={`M8 ${y}h6m5 0h7m5 0h4`} />
			<path class="mark" d={`M16.5 ${y}l-.8 2M28.5 ${y}l-.8 2`} />
		{/each}
	{:else if kind === 'xlsx'}
		<rect class="head" x="8" y="19" width="27" height="7" />
		<path class="grid" d="M8 19h27v26H8zM8 26h27M8 32.3h27M8 38.6h27M17 19v26M26 19v26" />
	{:else}
		<path
			class="mark"
			d="M14 20c-3 0-3 1.5-3 4s0 4-3 4.5c3 .5 3 2 3 4.5s0 4 3 4"
			transform="translate(0 3)"
		/>
		<path
			class="mark"
			d="M30 20c3 0 3 1.5 3 4s0 4 3 4.5c-3 .5-3 2-3 4.5s0 4-3 4"
			transform="translate(-1 3)"
		/>
		<path class="ink" d="M17 27h9M17 32h6M17 37h9" />
	{/if}
</svg>

<style>
	.sheet {
		overflow: visible;
		transition: translate 280ms cubic-bezier(0.34, 1.5, 0.64, 1);
	}
	.paper {
		fill: var(--card);
	}
	.paper,
	.fold {
		stroke: var(--border);
		stroke-width: 1.5;
	}
	.ink,
	.mark,
	.grid {
		stroke: currentColor;
		stroke-width: 1.5;
		stroke-linecap: round;
	}
	.ink {
		opacity: 0.5;
	}
	.grid {
		opacity: 0.45;
		stroke-width: 1;
	}
	.mark {
		stroke: var(--action-focal);
	}
	.head {
		fill: var(--action-focal);
		opacity: 0.35;
	}
	:global([aria-pressed='true']) > .sheet {
		translate: 0 -3px;
	}
	:global([aria-pressed='true']) > .sheet .paper,
	:global([aria-pressed='true']) > .sheet .fold {
		stroke: color-mix(in oklab, currentColor 45%, transparent);
	}
	:global(button:active) > .sheet {
		translate: 0 1px;
		transition-duration: 100ms;
	}
	@media (prefers-reduced-motion: reduce) {
		.sheet {
			transition: none;
		}
	}
</style>
