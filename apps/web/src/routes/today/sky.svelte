<!-- The top of the day. The light stands where it stands for the person reading; it moves with the
     clock, once a minute at most, and never on its own. -->
<script lang="ts">
	import { resolveColor, subscribeToTheme } from '@openpost/dither/engine';
	import { themeFill } from '@openpost/ui/components/dither';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { greetingAt, lightAt, nearestInk, paintSky, skyAt, type Ink } from './sky.ts';

	let { now }: { now: number } = $props();

	const CELL = 2;
	const CHARTS = ['--chart-1', '--chart-2', '--chart-3', '--chart-4', '--chart-5'];

	const date = $derived(new Date(now));
	const minutes = $derived(date.getHours() * 60 + date.getMinutes());
	const sky = $derived(skyAt(minutes));
	const dithered = $derived(themeFill() === 'gradient');
	const greeting = $derived(
		{
			morning: m.today_greeting_morning,
			afternoon: m.theme_preview_dashboard_eyebrow,
			evening: m.today_greeting_evening
		}[greetingAt(minutes)]()
	);
	const day = $derived(
		new Intl.DateTimeFormat(getLocaleTag(), {
			weekday: 'long',
			month: 'long',
			day: 'numeric'
		}).format(date)
	);

	let band = $state<HTMLElement>();
	let canvas = $state<HTMLCanvasElement>();
	let words = $state<HTMLElement>();
	let width = $state(0);
	let height = $state(0);
	let theme = $state(0);
	const light = $derived(lightAt(sky, width < 640));

	$effect(() => subscribeToTheme(() => (theme += 1)));

	$effect(() => {
		void theme;
		if (!canvas || !words || !band || !width || !height || !dithered) return;
		const columns = Math.ceil(width / CELL);
		const lines = Math.ceil(height / CELL);
		const context = canvas.getContext('2d');
		if (!context) return;
		canvas.width = columns;
		canvas.height = lines;
		const read = (name: string): Ink => {
			const [r, g, b] = resolveColor(name, band);
			return [r * 255, g * 255, b * 255];
		};
		const charts = CHARTS.map(read);
		const air = nearestInk(charts, sky.phase === 'day' || sky.phase === 'dawn' ? 215 : 265);
		const [red, green, blue] = read('--background');
		const inks = {
			light: nearestInk(charts, 20),
			air,
			// Light ink on a dark page is a star. Dark ink on a light one is a speck of dirt.
			star: red + green + blue < 384 ? read('--foreground') : air
		};
		const frame = band.getBoundingClientRect();
		const box = words.getBoundingClientRect();
		const rtl = getComputedStyle(band).direction === 'rtl';
		const image = context.createImageData(columns, lines);
		paintSky(image.data, columns, lines, sky, inks, {
			right: (rtl ? frame.right - box.left : box.right - frame.left) / CELL,
			top: (box.top - frame.top) / CELL,
			bottom: (box.bottom - frame.top) / CELL
		});
		context.putImageData(image, 0, 0);
	});
</script>

<header
	bind:this={band}
	bind:clientWidth={width}
	bind:clientHeight={height}
	class="sky"
	data-testid="today-sky"
	data-phase={sky.phase}
>
	{#if dithered}
		<canvas bind:this={canvas} aria-hidden="true" class="rtl:-scale-x-100"></canvas>
	{:else}
		<span
			class="plain rtl:-scale-x-100"
			aria-hidden="true"
			style:--light-x={`${light.x * 100}%`}
			style:--light-y={`${light.y * 100}%`}
			style:--light-ink={sky.phase === 'night' ? 'var(--muted-foreground)' : 'var(--chart-1)'}
		></span>
	{/if}
	<div class="column">
		<div bind:this={words} class="words">
			<h1 data-theme-type="title" data-app-title>{greeting}</h1>
			<p class="text-sm text-muted-foreground">
				<time datetime={date.toISOString().slice(0, 10)}>{day}</time>
			</p>
		</div>
	</div>
</header>

<style>
	.sky {
		position: relative;
		flex-shrink: 0;
		overflow: hidden;
		border-bottom: 1px solid var(--border);
	}
	canvas,
	.plain {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		image-rendering: pixelated;
		pointer-events: none;
	}
	.plain {
		background:
			radial-gradient(
				circle at var(--light-x) var(--light-y),
				color-mix(in oklab, var(--light-ink) 70%, transparent) 0 0.9rem,
				color-mix(in oklab, var(--light-ink) 12%, transparent) 0.95rem,
				transparent 9rem
			),
			linear-gradient(to bottom, color-mix(in oklab, var(--chart-2) 9%, transparent), transparent);
	}
	.column {
		position: relative;
		display: flex;
		width: 100%;
		max-width: calc(60rem + 2 * var(--theme-page-gutter));
		min-height: 8rem;
		align-items: flex-end;
		margin-inline: auto;
		padding: 1.5rem var(--theme-page-gutter) 1.25rem;
	}
	.words {
		width: fit-content;
		max-width: 100%;
	}
	@media (min-width: 48rem) {
		.column {
			min-height: 9.5rem;
		}
	}
	@media (forced-colors: active) {
		canvas,
		.plain {
			display: none;
		}
	}
</style>
