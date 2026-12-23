<script lang="ts">
	import type { MoveTarget } from './calendar-drag.svelte.ts';

	/** The place held open for a post. It says exactly when the post would go out. */
	let { target }: { target: MoveTarget } = $props();
</script>

<div class="ghost" data-calendar-ghost aria-hidden="true">{target.label}</div>

<style>
	.ghost {
		display: flex;
		height: 100%;
		align-items: center;
		overflow: hidden;
		border: 1.5px dashed var(--primary);
		border-radius: var(--radius-md);
		background: color-mix(in oklch, var(--primary) 10%, var(--card));
		padding-inline: 0.375rem;
		color: var(--foreground);
		font-size: 0.8125rem;
		font-weight: 500;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
</style>
