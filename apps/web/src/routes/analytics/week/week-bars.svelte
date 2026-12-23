<!-- A few bars, each with its own number and name, so no axis is needed. -->
<script lang="ts">
	import { themeFill } from '@openpost/ui/components/dither';
	import { cssColor, fillPatternSpec } from '@openpost/dither/engine';
	import { getLocaleTag } from '#lib/i18n.ts';

	let {
		values,
		names,
		label,
		color
	}: {
		values: readonly number[];
		/** One per bar, or only the first and the last. */
		names: readonly string[];
		label: string;
		color: string;
	} = $props();

	const HEIGHT = 200;
	const CELL = 2;
	const uid = $props.id();
	const snap = (value: number) => Math.round(value / CELL) * CELL;
	const compact = new Intl.NumberFormat(getLocaleTag(), {
		notation: 'compact',
		maximumFractionDigits: 1
	});
	const plain = new Intl.NumberFormat(getLocaleTag());

	/** Densest at the top of each bar. Themes without dither fill flat. */
	const pattern = $derived(
		fillPatternSpec({
			cell: CELL,
			fill: themeFill(),
			level: 0.85,
			floor: 0.125,
			ramp: { at: 0, edge: 'top', extent: HEIGHT + CELL * 8, length: HEIGHT * 0.9 }
		})
	);

	let width = $state(0);
	const most = $derived(Math.max(1, ...values));
	const step = $derived(width / Math.max(1, values.length));
	const gap = $derived(Math.min(12, step * 0.2));
	const bars = $derived(
		values.map((value, at) => {
			const height = value > 0 ? Math.max(2 * CELL, snap((value / most) * HEIGHT)) : 0;
			const x = snap(at * step + gap / 2);
			return {
				value,
				x,
				y: HEIGHT - height,
				width: Math.max(CELL, snap((at + 1) * step - gap / 2) - x),
				height
			};
		})
	);
	const named = $derived(names.length === values.length);
	const summary = $derived(
		`${label}: ${values.map((value, at) => `${named ? `${names[at]} ` : ''}${plain.format(value)}`).join(', ')}`
	);
</script>

<figure role="img" aria-label={summary} bind:clientWidth={width}>
	<div class="values" aria-hidden="true">
		{#each bars as bar, at (at)}
			<span
				style:inset-block-end="{bar.height + 4}px"
				style:inset-inline-start="{at * step}px"
				style:width="{step}px"
				>{bar.value > 0
					? bar.value >= 10_000
						? compact.format(bar.value)
						: plain.format(bar.value)
					: ''}</span
			>
		{/each}
		<svg {width} height={HEIGHT} style:color={cssColor(color)}>
			<defs>
				{#each bars as bar, at (at)}
					<pattern
						id="{uid}-{at}"
						x={pattern.x}
						y={bar.y}
						width={pattern.width}
						height={pattern.height}
						patternUnits="userSpaceOnUse"
					>
						<path d={pattern.path} transform="scale({pattern.cell})" fill="currentColor" />
					</pattern>
				{/each}
			</defs>
			{#each bars as bar, at (at)}
				{#if bar.height > 0}
					<rect x={bar.x} y={bar.y} width={bar.width} height={bar.height} fill="url(#{uid}-{at})" />
					<rect x={bar.x} y={bar.y} width={bar.width} height={CELL} fill="currentColor" />
				{:else}
					<rect x={bar.x} y={HEIGHT - 1} width={bar.width} height="1" style:fill="var(--border)" />
				{/if}
			{/each}
		</svg>
	</div>
	<div class="names" class:ends={!named} aria-hidden="true">
		{#each names as name, at (at)}<span>{name}</span>{/each}
	</div>
</figure>

<style>
	figure {
		min-width: 0;
		padding-block-start: 1.5rem;
	}
	.values {
		position: relative;
		height: 200px;
	}
	.values span,
	.names {
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
		text-align: center;
	}
	.values span {
		position: absolute;
		font-weight: 600;
		white-space: nowrap;
	}
	svg {
		display: block;
		shape-rendering: crispEdges;
	}
	:global([dir='rtl']) svg {
		transform: scaleX(-1);
	}
	.names {
		display: flex;
		margin-block-start: 0.5rem;
		color: var(--muted-foreground);
	}
	.ends {
		justify-content: space-between;
	}
	.names:not(.ends) span {
		flex: 1;
		min-width: 0;
		white-space: nowrap;
	}
</style>
