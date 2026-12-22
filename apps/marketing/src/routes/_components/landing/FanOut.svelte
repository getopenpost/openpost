<script lang="ts">
	import { SocialPreview, createPreviewModel, type PreviewModel } from '@openpost/social-preview';
	import { onMount } from 'svelte';
	import { paintWipe, type WipePattern } from '../motion/dither-wipe';

	/**
	 * One update becomes a version for each channel. On a wide screen the section holds while the
	 * reader scrolls: the update types itself, breaks into pixels, and each stream prints a real
	 * preview card in its own inks and its own pattern. Everywhere else, and without JavaScript, the finished cards are simply there.
	 */
	const update = 'Twelve new cups came out of the kiln today. In the shop on Friday.';
	const identity = {
		displayName: 'Tejo Clay Studio',
		handle: 'tejoclay',
		avatarUrl: '/assets/marketing/studio-cup-480.webp'
	};
	const photo = {
		id: 'cup',
		kind: 'image' as const,
		src: '/assets/marketing/studio-cup-480.webp',
		alt: 'A green ceramic cup on a studio workbench'
	};
	const text = (value: string) => [{ id: 'primary', text: value }];
	const versions: { channel: string; change: string; model: PreviewModel }[] = [
		{
			channel: 'X',
			change: 'Cut to fit 280 characters',
			model: createPreviewModel({
				platform: 'x',
				identity,
				segments: text(
					'Kiln’s open. Twelve new cups, no two the same green.\n\nIn the shop Friday, 10:00.'
				)
			})
		},
		{
			channel: 'Instagram',
			change: 'Photo first',
			model: createPreviewModel({
				platform: 'instagram',
				identity,
				segments: text('Fresh out of the kiln. In the shop on Friday. #ceramics #handmade'),
				media: [{ ...photo, aspectRatio: 1 }]
			})
		},
		{
			channel: 'LinkedIn',
			change: 'The longer story',
			model: createPreviewModel({
				platform: 'linkedin',
				identity,
				segments: text(
					'We opened the kiln this morning.\n\nTwelve cups went in with the same glaze. Twelve different greens came out.\n\nCustomers ask us to make them match. We tell them this is the point.'
				),
				media: [{ ...photo, aspectRatio: 1.5 }]
			})
		},
		{
			channel: 'Threads',
			change: 'Asked as a poll',
			model: createPreviewModel({
				platform: 'threads',
				identity,
				segments: text('Twelve new cups, twelve greens. Which one would you keep?'),
				poll: {
					options: ['The dark one', 'The pale one', 'All twelve'],
					durationLabel: '24h left'
				}
			})
		},
		{
			channel: 'TikTok',
			change: 'Vertical',
			model: createPreviewModel({
				platform: 'tiktok',
				format: 'photo',
				identity,
				segments: text('Opening the kiln #pottery'),
				media: [{ ...photo, aspectRatio: 9 / 16 }]
			})
		}
	];

	/** Every channel prints its own way: its inks, the marks in its stream, and its edge pattern. */
	const presses: { inks: [string, string]; pattern: WipePattern }[] = [
		{ inks: ['#fffaf0', '#b9ad97'], pattern: 'lines' },
		{ inks: ['#ff5c8a', '#ffb648'], pattern: 'dots' },
		{ inks: ['#58a6ff', '#c4dfff'], pattern: 'bayer' },
		{ inks: ['#c3a2ff', '#fffaf0'], pattern: 'hatch' },
		{ inks: ['#2ff3e0', '#ff3b5c'], pattern: 'columns' }
	];

	const CELL = 2;
	const PER_STREAM = 460;
	let track: HTMLElement;
	let pin: HTMLElement;
	let source: HTMLElement;
	let canvas: HTMLCanvasElement;
	let cards = $state<HTMLElement[]>([]);
	let typed = $state(update.length);

	const clamp = (value: number) => Math.min(1, Math.max(0, value));
	const span = (value: number, from: number, to: number) => clamp((value - from) / (to - from));
	const noise = (seed: number) => {
		const value = Math.sin(seed * 127.1) * 43758.5453;
		return value - Math.floor(value);
	};

	onMount(() => {
		const wide = matchMedia(
			'(min-width: 960px) and (min-height: 620px) and (prefers-reduced-motion: no-preference)'
		);
		const context = canvas.getContext('2d');
		if (!context) return;
		type Stream = { from: [number, number]; to: [number, number]; width: number };
		let streams: Stream[] = [];
		let frame = 0;
		let shown = -1;
		let clock = 0;
		let last = 0;
		let near = false;

		/** One mark, in cells: a bar, a round dot, a square, a slanted dash, or a split pair. */
		const mark = (
			pattern: WipePattern,
			inks: [string, string],
			x: number,
			y: number,
			i: number
		) => {
			const big = i % 7 === 0 ? 1 : 0;
			context.fillStyle = inks[i % 3 === 0 ? 1 : 0];
			if (pattern === 'lines') context.fillRect(x, y, 1, 3 + big * 4);
			else if (pattern === 'dots') {
				const size = 2 + big;
				context.fillRect(x - 1, y, size + 2, size);
				context.fillRect(x, y - 1, size, size + 2);
			} else if (pattern === 'bayer') context.fillRect(x, y, 1 + big, 1 + big);
			else if (pattern === 'hatch') {
				for (let step = 0; step < 4 + big * 2; step++) context.fillRect(x + step, y - step, 1, 1);
			} else {
				context.fillStyle = inks[0];
				context.fillRect(x, y, 2 + big * 3, 1);
				context.fillStyle = inks[1];
				context.fillRect(x + 1, y + 1, 2 + big * 3, 1);
			}
		};
		const measure = () => {
			const box = pin.getBoundingClientRect();
			canvas.width = Math.ceil(box.width / CELL);
			canvas.height = Math.ceil(box.height / CELL);
			const start = source.getBoundingClientRect();
			streams = cards.map((card) => {
				const end = card.getBoundingClientRect();
				return {
					from: [start.left + start.width / 2 - box.left, start.bottom - box.top - 6],
					to: [end.left + end.width / 2 - box.left, end.top - box.top + 24],
					width: end.width
				};
			});
		};
		const draw = (progress: number) => {
			context.clearRect(0, 0, canvas.width, canvas.height);
			streams.forEach((stream, index) => {
				const press = presses[index];
				if (!press) return;
				const open = span(progress, 0.2 + index * 0.075, 0.36 + index * 0.075);
				if (open <= 0) return;
				// Dense while a card is being built, then a trickle.
				const density =
					0.16 + 0.84 * (1 - span(progress, 0.5 + index * 0.075, 0.7 + index * 0.075));
				const [x0, y0] = stream.from;
				const [x1, y1] = stream.to;
				for (let i = 0; i < PER_STREAM; i++) {
					const seed = index * 1000 + i;
					if (noise(seed + 0.5) > density) continue;
					const t = (noise(seed) + clock * (0.16 + 0.1 * noise(seed + 0.3))) % 1;
					if (t > open) continue;
					const eased = t * t * (3 - 2 * t);
					// Gather at the update, spread across the card's width on arrival.
					const spread = (noise(seed + 0.7) - 0.5) * (34 + stream.width * 0.86 * Math.pow(t, 4));
					const x = x0 + (x1 - x0) * Math.pow(eased, 1.25) + spread;
					const y = y0 + (y1 - y0) * t;
					// The larger marks are rarer.
					if (press.pattern !== 'bayer' && i % 5 > 2) continue;
					mark(press.pattern, press.inks, Math.round(x / CELL), Math.round(y / CELL), i);
				}
			});
		};
		const apply = (progress: number) => {
			typed = Math.round(update.length * span(progress, 0.02, 0.2));
			cards.forEach((card, index) => {
				const built = span(progress, 0.34 + index * 0.075, 0.6 + index * 0.075);
				paintWipe(card, built, presses[index]?.pattern);
				card.parentElement?.style.setProperty('--built', String(span(built, 0.7, 1)));
			});
		};
		const finish = () => {
			typed = update.length;
			for (const card of cards) {
				paintWipe(card, 1);
				card.parentElement?.style.removeProperty('--built');
			}
			context.clearRect(0, 0, canvas.width, canvas.height);
		};
		const tick = (now: number) => {
			frame = requestAnimationFrame(tick);
			const delta = Math.min(0.05, (now - last) / 1000);
			last = now;
			clock += delta;
			const box = track.getBoundingClientRect();
			const target = clamp((0 - box.top + innerHeight * 0.28) / (box.height - innerHeight * 0.9));
			shown = shown < 0 ? target : shown + (target - shown) * (1 - Math.exp(-delta / 0.09));
			if (Math.abs(target - shown) < 0.0005) shown = target;
			apply(shown);
			draw(shown);
		};
		const settle = () => {
			cancelAnimationFrame(frame);
			frame = 0;
			if (!wide.matches) return finish();
			measure();
			if (!near) return;
			last = performance.now();
			frame = requestAnimationFrame(tick);
		};
		const seen = new IntersectionObserver(
			([entry]) => {
				near = entry?.isIntersecting ?? false;
				settle();
			},
			{ rootMargin: '200px' }
		);
		seen.observe(track);
		const resized = new ResizeObserver(() => {
			if (wide.matches) measure();
		});
		resized.observe(pin);
		for (const card of cards) resized.observe(card);
		wide.addEventListener('change', settle);
		return () => {
			cancelAnimationFrame(frame);
			seen.disconnect();
			resized.disconnect();
			wide.removeEventListener('change', settle);
		};
	});
</script>

<section class="fan" aria-labelledby="fan-title" bind:this={track}>
	<div class="pin" bind:this={pin}>
		<canvas bind:this={canvas} aria-hidden="true"></canvas>
		<div class="top">
			<h2 id="fan-title">One update.<br />A version for<br />each channel.</h2>
			<div class="source" bind:this={source}>
				<div>
					<p class="label">Your update</p>
					<p class="update">
						<span class="sr-only">{update}</span>
						<span aria-hidden="true">
							{update.slice(0, typed)}<i class:done={typed === update.length}></i><span
								class="ghost">{update.slice(typed)}</span
							>
						</span>
					</p>
				</div>
				<img src={photo.src} alt="" width="480" height="320" loading="lazy" />
			</div>
		</div>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<ul class="cards" tabindex="0" aria-label="The same update on five channels">
			{#each versions as version, index (version.model.platform)}
				<li style:--drop="{[0, 34, 10, 44, 20][index]}px">
					<div class="card" bind:this={cards[index]} inert data-agent-exclude>
						<SocialPreview model={version.model} compact scheme="light" />
					</div>
					<p><span class="sr-only">{version.channel}: </span>{version.change}</p>
				</li>
			{/each}
		</ul>
	</div>
</section>

<style>
	.fan {
		position: relative;
		margin: clamp(4rem, 8vw, 7rem) var(--landing-inset) 0;
		border-radius: var(--landing-radius);
		background: var(--art-deep);
		color: var(--art-cream);
	}
	.pin {
		position: relative;
		overflow: clip;
		display: flex;
		flex-direction: column;
		padding-block: clamp(3.5rem, 8vw, 6rem) 4rem;
		border-radius: inherit;
	}
	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		image-rendering: pixelated;
		pointer-events: none;
	}
	.top {
		position: relative;
		width: min(100% - 2rem, 78rem);
		margin-inline: auto;
		display: grid;
		gap: 2rem;
	}
	h2 {
		font-size: clamp(2.25rem, 4.6vw, 4.25rem);
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.04em;
		text-wrap: balance;
	}
	.source {
		display: grid;
		grid-template-columns: 1fr 7rem;
		gap: 1rem;
		padding: 1rem;
		border-radius: 1rem;
		background: var(--art-cream);
		color: var(--art-outline);
	}
	.source img {
		width: 100%;
		height: 100%;
		min-height: 6rem;
		border-radius: 0.5rem;
		object-fit: cover;
	}
	.label {
		font-size: 0.875rem;
		opacity: 0.72;
	}
	.update {
		margin-top: 0.375rem;
		font-size: 1.1875rem;
		font-weight: 500;
		line-height: 1.35;
		letter-spacing: -0.015em;
	}
	.ghost {
		visibility: hidden;
	}
	i {
		display: inline-block;
		width: 2px;
		height: 1.1em;
		margin-inline: 1px -3px;
		vertical-align: text-bottom;
		background: var(--art-orange);
	}
	i.done {
		visibility: hidden;
	}
	.cards {
		position: relative;
		display: flex;
		gap: 1rem;
		margin-top: 2.5rem;
		padding-inline: 1rem;
		overflow-x: auto;
		overscroll-behavior-x: contain;
		scroll-snap-type: x mandatory;
		scroll-padding-inline: 1rem;
		scrollbar-width: none;
		align-items: start;
	}
	.cards:focus-visible {
		outline: 2px solid var(--art-amber);
		outline-offset: 4px;
	}
	li {
		flex: 0 0 min(78vw, 19rem);
		scroll-snap-align: start;
	}
	.card {
		overflow: hidden;
		max-height: 30rem;
		border-radius: 0.75rem;
		background: #fff;
	}
	li p {
		position: relative;
		opacity: var(--built, 1);
		margin-top: 0.75rem;
		background: var(--art-deep);
		font-size: 0.9375rem;
		color: color-mix(in oklab, var(--art-cream) 82%, var(--art-deep));
	}
	@media (min-width: 720px) {
		.top {
			grid-template-columns: minmax(0, 1fr) minmax(20rem, 29rem);
			align-items: center;
			width: min(100% - 3rem, 78rem);
		}
		.cards {
			padding-inline: 1.5rem;
			scroll-padding-inline: 1.5rem;
		}
	}
	@media (min-width: 960px) {
		.cards {
			width: min(100% - 3rem, 88rem);
			margin: 4.5rem auto 0;
			padding-inline: 0;
			display: grid;
			grid-template-columns: repeat(5, minmax(0, 1fr));
			gap: 1.125rem;
			overflow: visible;
		}
		li {
			padding-top: var(--drop);
		}
		.card {
			max-height: min(30rem, 46vh);
		}
	}
	@media (min-width: 960px) and (min-height: 620px) and (prefers-reduced-motion: no-preference) {
		.fan {
			height: 250vh;
		}
		.pin {
			position: sticky;
			top: 0;
			height: 100vh;
			padding-block: calc(4rem + 4vh) 0;
		}
	}
	/* Nothing drives the pinned scroll without scripts, so the section keeps its own height. */
	@media (scripting: none) {
		.fan {
			height: auto;
		}
		.pin {
			position: relative;
			height: auto;
			padding-block: clamp(3.5rem, 8vw, 6rem) 4rem;
		}
	}
</style>
