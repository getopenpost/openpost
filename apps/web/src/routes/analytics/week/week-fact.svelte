<!-- One number of the week, large, with what it is compared with and the days behind it. -->
<script lang="ts">
	import WeekBars from './week-bars.svelte';

	let {
		value,
		label,
		note,
		daily,
		names,
		chartLabel = label,
		color
	}: {
		value: string;
		label: string;
		note: string;
		daily: readonly number[];
		/** One name per bar, or only the first and the last. */
		names: readonly string[];
		/** What one bar counts, when that is not what the number counts. */
		chartLabel?: string;
		color: string;
	} = $props();
</script>

<div class="fact">
	<div class="min-w-0">
		<p class="value" style:--digits={Math.max(value.length, 3)}>{value}</p>
		<h2 class="text-xl font-semibold text-balance sm:text-2xl">{label}</h2>
		<p class="mt-1 text-muted-foreground tabular-nums">{note}</p>
	</div>
	<div class="min-w-0">
		<WeekBars values={daily} {names} label={chartLabel} {color} />
	</div>
</div>

<style>
	.fact {
		display: grid;
		gap: 1.5rem;
		align-items: center;
	}
	/* As large as its digits allow, so a long number never wraps. */
	.value {
		font-size: clamp(1.75rem, calc(150cqi / var(--digits)), 9rem);
		font-weight: 600;
		letter-spacing: -0.045em;
		line-height: 1;
		margin-block-end: 0.75rem;
		white-space: nowrap;
	}
	@container (min-width: 44rem) {
		.fact {
			grid-template-columns: repeat(2, minmax(0, 1fr));
			gap: 3rem;
		}
		.value {
			font-size: clamp(1.75rem, calc(74cqi / var(--digits)), 11rem);
		}
	}
</style>
