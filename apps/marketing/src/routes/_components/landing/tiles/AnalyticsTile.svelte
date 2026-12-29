<script lang="ts">
	import { untrack } from 'svelte';
	import { ditherSurface } from '@openpost/dither';
	import { live } from '../../motion/live';

	/** Two weeks of sample numbers. It changes measure by itself until someone points at a bar. */
	const measures = [
		{ name: 'Views', values: [31, 44, 38, 52, 47, 60, 41, 58, 126, 97, 72, 66, 81, 74], unit: 102 },
		{ name: 'Likes', values: [22, 30, 41, 35, 44, 39, 52, 48, 88, 120, 84, 61, 55, 70], unit: 9 },
		{
			name: 'Replies',
			values: [12, 28, 20, 46, 31, 38, 64, 42, 71, 58, 118, 77, 49, 62],
			unit: 1.4
		}
	];
	const PEAK = 132;
	const count = measures[0]?.values.length ?? 0;
	let chosen = $state(0);
	let grown = $state(true);
	let pointed = $state<number>();
	const measure = $derived(measures[chosen] ?? measures[0]!);
	const best = $derived(measure.values.indexOf(Math.max(...measure.values)));
	const day = $derived(pointed ?? best);
	const amount = $derived(Math.round((measure.values[day] ?? 0) * measure.unit));
	/** The number rolls toward `amount`. */
	let rolling = $state(Math.round((measures[0]?.values[8] ?? 0) * (measures[0]?.unit ?? 1)));
	let timer: ReturnType<typeof setInterval> | undefined;
	let touched = false;

	$effect(() => {
		const goal = amount;
		const from = untrack(() => rolling);
		if (goal === from) return;
		if (!active) {
			rolling = goal;
			return;
		}
		const began = performance.now();
		let frame = requestAnimationFrame(function roll(now) {
			const t = Math.min(1, (now - began) / 420);
			rolling = Math.round(from + (goal - from) * (1 - Math.pow(1 - t, 3)));
			if (t < 1) frame = requestAnimationFrame(roll);
		});
		return () => cancelAnimationFrame(frame);
	});

	let played = false;
	let active = $state(false);
	let entrance = 0;
	function play(visible: boolean) {
		clearInterval(timer);
		active = visible;
		cancelAnimationFrame(entrance);
		if (!visible) {
			grown = true;
			return;
		}
		if (!played) {
			played = true;
			grown = false;
			entrance = requestAnimationFrame(() => {
				entrance = requestAnimationFrame(() => (grown = true));
			});
		}
		if (!touched) timer = setInterval(() => (chosen = (chosen + 1) % measures.length), 3200);
	}
	function point(event: PointerEvent) {
		if (!(event.currentTarget instanceof HTMLElement)) return;
		const box = event.currentTarget.getBoundingClientRect();
		pointed = Math.min(
			count - 1,
			Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * count))
		);
		touched = true;
		clearInterval(timer);
	}
	function choose(index: number) {
		chosen = index;
		touched = true;
		clearInterval(timer);
	}
	$effect(() => () => clearInterval(timer));
</script>

<div class="numbers" use:live={play}>
	<div class="top">
		<p>
			<strong>{rolling.toLocaleString('en')}</strong>
			<span>
				{pointed === undefined ? 'on your best day' : `on 12/${String(day + 1).padStart(2, '0')}`}
			</span>
		</p>
		<div class="measures" role="group" aria-label="Sample measure">
			{#each measures as item, index (item.name)}
				<button type="button" aria-pressed={chosen === index} onclick={() => choose(index)}>
					{item.name}
				</button>
			{/each}
		</div>
	</div>
	<div
		class="bars"
		dir="ltr"
		class:grown
		role="presentation"
		use:ditherSurface={{ direction: 'up' }}
		onpointermove={point}
		onpointerleave={() => (pointed = undefined)}
	>
		{#each measure.values as value, index (index)}
			<div class="bar" class:lit={index === day} style:--at={index} style:--tall={value / PEAK}>
				<i></i>
			</div>
		{/each}
	</div>
	<p class="note">Sample data</p>
</div>

<style>
	.numbers {
		display: flex;
		flex-direction: column;
		height: 100%;
		padding: 0.875rem 1rem 0;
	}
	.top {
		display: flex;
		flex-wrap: wrap;
		align-items: start;
		justify-content: space-between;
		gap: 0.5rem;
	}
	.top p {
		display: grid;
	}
	strong {
		font-size: 1.875rem;
		font-weight: 550;
		line-height: 1.1;
		letter-spacing: -0.03em;
		font-variant-numeric: tabular-nums;
	}
	span,
	.note {
		font-size: 0.8125rem;
		color: var(--muted-foreground);
	}
	.measures {
		display: flex;
		margin-inline-end: -0.375rem;
	}
	button {
		min-height: 2rem;
		padding-inline: 0.5rem;
		border-radius: 0.5rem;
		font-size: 0.8125rem;
		font-weight: 500;
		color: var(--muted-foreground);
		cursor: pointer;
		transition: color 160ms ease-out;
	}
	@media (pointer: coarse) {
		button {
			min-height: 2.75rem;
		}
	}
	button[aria-pressed='true'],
	button:hover {
		color: var(--foreground);
	}
	button[aria-pressed='true'] {
		background: color-mix(in oklab, var(--foreground) 7%, transparent);
	}
	button:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	.bars {
		display: grid;
		flex: 1;
		grid-template-columns: repeat(14, minmax(0, 1fr));
		min-height: 0;
		margin-top: 0.75rem;
		border-bottom: 1px solid color-mix(in oklab, var(--foreground) 12%, transparent);
	}
	.bar {
		display: grid;
		align-items: end;
		padding-inline: 12%;
	}
	i {
		height: 100%;
		/* The product's own charts are dithered: dense at the top, thinning toward the baseline. */
		background: color-mix(in oklab, var(--foreground) 34%, transparent);
		mask-image: var(--dither-mask);
		mask-size: var(--dither-mask-size);
		clip-path: inset(calc(100% - var(--tall) * 100%) 0 0 round 0.25rem 0.25rem 0 0);
		transition:
			clip-path 620ms cubic-bezier(0.25, 1.1, 0.4, 1) calc(var(--at) * 22ms),
			background-color 160ms ease-out;
	}
	.bars:not(.grown) i {
		clip-path: inset(100% 0 0 round 0.25rem 0.25rem 0 0);
		transition: none;
	}
	.lit i {
		background: var(--primary);
	}
	.note {
		padding-block: 0.5rem 0.625rem;
	}
	@media (prefers-reduced-motion: reduce) {
		i {
			transition: none;
		}
	}
</style>
