<script lang="ts">
	import { SocialPreview, createPreviewModel, type PreviewModel } from '@openpost/social-preview';
	import { onMount } from 'svelte';
	import { reveal } from '../motion/reveal';
	import { createPath, drawPlane, drawTrail, type Path } from '@openpost/ui/plane';

	/**
	 * One update, and the version each network gets. On a wide screen the picture holds still while
	 * the reader scrolls: the update leaves as five paper planes, and each one unfolds into a post.
	 * Everywhere else, and without scripts, the finished posts are simply there. Sample data.
	 */
	const update = 'Twelve new cups came out of the kiln today. In the shop on Friday.';
	const identity = {
		displayName: 'Tejo Clay',
		handle: 'tejoclay',
		avatarUrl: '/assets/marketing/studio-cup-480.webp'
	};
	const cup = {
		id: 'cup',
		kind: 'image' as const,
		src: '/assets/marketing/studio-cup-480.webp',
		alt: 'A green ceramic cup on a studio workbench'
	};
	const shelf = {
		id: 'shelf',
		kind: 'image' as const,
		src: '/assets/marketing/studio-shelf.webp',
		alt: 'Four green cups on a wooden shelf'
	};
	const text = (value: string) => [{ id: 'primary', text: value }];
	/** `drop` staggers the row, in pixels. `spare` leaves the row when five posts would be too small. */
	const versions: { channel: string; drop: number; spare?: boolean; model: PreviewModel }[] = [
		{
			channel: 'X',
			drop: 26,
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
			drop: 58,
			model: createPreviewModel({
				platform: 'instagram',
				identity,
				segments: text('Fresh out of the kiln. In the shop on Friday. #ceramics #handmade'),
				media: [{ ...cup, aspectRatio: 1 }]
			})
		},
		{
			channel: 'LinkedIn',
			drop: 14,
			model: createPreviewModel({
				platform: 'linkedin',
				identity,
				segments: text(
					'Twelve cups went into the kiln with the same glaze. Twelve different greens came out. Customers ask us to make them match, and we tell them this is the point.'
				),
				media: [{ ...shelf, aspectRatio: 1.5 }]
			})
		},
		{
			channel: 'Threads',
			drop: 64,
			spare: true,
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
			drop: 0,
			model: createPreviewModel({
				platform: 'tiktok',
				format: 'photo',
				identity,
				segments: text('Opening the kiln #pottery'),
				media: [
					{
						id: 'hands',
						kind: 'image',
						src: '/assets/marketing/studio-hands-tall.webp',
						alt: 'Two hands around a green cup',
						aspectRatio: 9 / 16
					}
				]
			})
		}
	];

	let track: HTMLElement;
	let stage: HTMLElement;
	let frame: HTMLElement;
	let source: HTMLElement;
	let row: HTMLElement;
	let sky: HTMLCanvasElement;
	let cards = $state<HTMLElement[]>([]);
	let typed = $state(update.length);

	const clamp = (value: number) => Math.min(1, Math.max(0, value));
	const span = (value: number, from: number, to: number) => clamp((value - from) / (to - from));
	const easeOut = (value: number) => 1 - Math.pow(1 - value, 3);

	onMount(() => {
		const context = sky.getContext('2d');
		if (!context) return;
		// The same conditions as the pinned layout in the styles below.
		const pinned = matchMedia(
			'(min-width: 60rem) and (min-height: 42rem) and (prefers-reduced-motion: no-preference)'
		);
		/** How far the posts may hang below the picture. The stage leaves this much room under it. */
		const overhang = 44;
		/** The posts in the row, and when each plane leaves and lands as a share of the pinned scroll. */
		let flights: { card: HTMLElement; path: Path; leaves: number; lands: number }[] = [];
		let size = 40;
		/** `enter` runs while the picture rises into place, `run` while it holds. */
		let shown = { enter: 0, run: 0 };
		let tick = 0;
		let last = 0;

		const measure = () => {
			const density = Math.min(2, devicePixelRatio || 1);
			sky.width = Math.round(sky.clientWidth * density);
			sky.height = Math.round(sky.clientHeight * density);
			size = Math.min(46, sky.clientWidth * 0.031);
			// A short window gets the same row, only smaller.
			const room = stage.clientHeight - row.offsetTop + overhang;
			row.style.scale = Math.min(1, room / row.offsetHeight).toFixed(3);
			const box = stage.getBoundingClientRect();
			const place = (node: Element) => {
				const rect = node.getBoundingClientRect();
				return {
					x: rect.left - box.left,
					y: rect.top - box.top,
					width: rect.width,
					height: rect.height
				};
			};
			const start = place(source);
			const from = { x: start.x + start.width / 2, y: start.y + start.height - 26 };
			const inRow = cards.filter((card) => card.offsetParent);
			const gap = 0.46 / Math.max(1, inRow.length - 1);
			flights = inRow.map((card, index) => {
				// The list item keeps its place while the card inside it moves.
				const slot = place(card.parentElement ?? card);
				const to = {
					x: slot.x + slot.width / 2,
					y: slot.y + Math.min(slot.height, 260) * 0.42
				};
				const across = to.x - from.x;
				// The middle plane has no distance to cover, so it swings out before it turns back.
				// The turn stays behind the update, or its trail would end in a hook beside it.
				const swing = Math.abs(across) < slot.width * 0.5 ? -start.width * 0.3 : across * 0.62;
				const side = index < inRow.length / 2 ? -1 : 1;
				const leaves = 0.03 + index * gap;
				const path = createPath(
					[
						{ ...from, s: 0.5 },
						{ x: from.x + swing * 0.55, y: from.y + 10, s: 0.72 },
						{ x: from.x + swing * 1.02, y: from.y + 6, s: 0.88 },
						{ x: to.x + side * slot.width * 0.16, y: to.y - 92, s: 1 },
						{ ...to, s: 1.15 }
					],
					900
				);
				return { card, path, leaves, lands: leaves + 0.31 };
			});
		};

		const paint = () => {
			const { enter, run } = shown;
			typed = Math.round(span(enter, 0.42, 1) * update.length);
			// The picture opens from the page's column to the full width.
			const inset = (1 - easeOut(enter)) * Math.max(0, (frame.offsetWidth - 1248) / 2);
			frame.style.clipPath = `inset(0 ${inset.toFixed(1)}px round var(--landing-radius))`;
			frame.style.setProperty('--zoom', (1.12 - 0.05 * enter - 0.07 * run).toFixed(4));
			frame.style.setProperty('--shade', (0.1 + 0.38 * easeOut(run)).toFixed(3));

			const density = sky.width / Math.max(1, sky.clientWidth);
			context.setTransform(density, 0, 0, density, 0, 0);
			context.clearRect(0, 0, sky.clientWidth, sky.clientHeight);
			flights.forEach(({ card, path, leaves, lands }, index) => {
				const t = span(run, leaves, lands);
				if (t > 0) drawTrail(context, path, { from: 0.04, to: t, fade: false }, '#fffaf0');
				// The plane opens out as it lands, and the post takes its place.
				const open = easeOut(span(run, lands - 0.035, lands + 0.075));
				card.style.opacity = String(span(open, 0, 0.35));
				card.style.transform =
					open >= 1
						? 'none'
						: `perspective(900px) translateY(${((1 - open) * -34).toFixed(1)}px) rotateX(${((1 - open) * 64).toFixed(1)}deg) rotateZ(${((1 - open) * (index % 2 ? 16 : -16)).toFixed(1)}deg) scale(${(0.36 + 0.64 * open).toFixed(3)})`;
				if (t <= 0 || open >= 0.5) return;
				context.globalAlpha = Math.min(1, t * 8) * (1 - open * 2);
				drawPlane(context, path.pose(t), size * (1 + open * 1.6));
				context.globalAlpha = 1;
			});
		};

		const aim = () => {
			const top = stage.getBoundingClientRect().top;
			const held = Number.parseFloat(getComputedStyle(stage).top) || 0;
			const box = track.getBoundingClientRect();
			return {
				enter: span(innerHeight - top, innerHeight * 0.12, innerHeight - held),
				run: span(held - box.top, 0, Math.max(1, box.height - stage.offsetHeight))
			};
		};
		/** Follows the scroll with a little weight, so a mouse wheel does not step through it. */
		const step = (now: number) => {
			const delta = Math.min(0.05, (now - last) / 1000);
			last = now;
			const goal = aim();
			const pull = 1 - Math.exp(-delta * 11);
			shown = {
				enter: shown.enter + (goal.enter - shown.enter) * pull,
				run: shown.run + (goal.run - shown.run) * pull
			};
			const settled =
				Math.abs(goal.run - shown.run) < 0.0004 && Math.abs(goal.enter - shown.enter) < 0.001;
			if (settled) shown = goal;
			paint();
			tick = settled ? 0 : requestAnimationFrame(step);
		};
		const wake = () => {
			if (tick || !pinned.matches) return;
			last = performance.now();
			tick = requestAnimationFrame(step);
		};
		const reset = () => {
			cancelAnimationFrame(tick);
			tick = 0;
			if (pinned.matches) {
				measure();
				shown = aim();
				paint();
				return;
			}
			typed = update.length;
			frame.removeAttribute('style');
			row.removeAttribute('style');
			for (const card of cards) card.removeAttribute('style');
			context.clearRect(0, 0, sky.width, sky.height);
		};
		const resized = new ResizeObserver(reset);
		resized.observe(stage);
		// Cards grow once their pictures and fonts arrive.
		if (cards[1]) resized.observe(cards[1]);
		pinned.addEventListener('change', reset);
		addEventListener('scroll', wake, { passive: true });
		return () => {
			cancelAnimationFrame(tick);
			resized.disconnect();
			pinned.removeEventListener('change', reset);
			removeEventListener('scroll', wake);
		};
	});
</script>

<section id="features" class="versions" aria-labelledby="versions-title">
	<div class="head marketing-shell" use:reveal>
		<h2 id="versions-title" class="landing-title">Write it once without sounding copy-pasted</h2>
		<p>Short on X, the whole story on LinkedIn, and you see each one before it goes out.</p>
	</div>
	<div class="track" bind:this={track}>
		<div class="stage" bind:this={stage}>
			<div class="frame" bind:this={frame}>
				<img
					src="/assets/marketing/studio-hands.webp"
					srcset="/assets/marketing/studio-hands-960.webp 960w, /assets/marketing/studio-hands.webp 2400w"
					sizes="(max-width: 48rem) 320px, 100vw"
					alt="A potter sets a finished green cup on a shelf"
					width="2400"
					height="1600"
					loading="lazy"
				/>
			</div>
			<canvas bind:this={sky} aria-hidden="true"></canvas>
			<div class="source" bind:this={source}>
				<div>
					<p class="label">Example update</p>
					<p class="update">
						{update.slice(0, typed)}<span class="rest">{update.slice(typed)}</span>
					</p>
				</div>
				<img src={cup.src} alt="" width="480" height="320" loading="lazy" />
			</div>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<ul bind:this={row} tabindex="0" aria-label="The same update on each network">
				{#each versions as version, index (version.channel)}
					<li class:spare={version.spare} style:--drop="{version.drop}px">
						<span class="sr-only">{version.channel}</span>
						<div class="card" bind:this={cards[index]} inert data-agent-exclude>
							<SocialPreview model={version.model} compact scheme="light" />
						</div>
					</li>
				{/each}
			</ul>
		</div>
	</div>
</section>

<style>
	.versions {
		scroll-margin-top: 5rem;
	}
	.head {
		display: grid;
		justify-items: center;
		gap: 1rem;
		text-align: center;
	}
	h2 {
		max-width: 20ch;
	}
	.head p {
		max-width: 46ch;
		font-size: clamp(1.0625rem, 1.3vw, 1.1875rem);
		line-height: 1.55;
		color: var(--muted-foreground);
		text-wrap: balance;
	}
	.track {
		margin-top: clamp(2rem, 4vw, 3.5rem);
		margin-inline: var(--landing-inset);
	}
	.stage {
		position: relative;
	}
	.frame {
		position: relative;
		overflow: clip;
		aspect-ratio: 4 / 3;
		border-radius: var(--landing-radius);
	}
	.frame img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		scale: var(--zoom, 1);
	}
	/* The picture steps back as the posts arrive. */
	.frame::after {
		position: absolute;
		inset: 0;
		background: rgb(38 26 18 / var(--shade, 0));
		content: '';
	}
	canvas {
		display: none;
	}
	.source,
	.card {
		border-radius: 0.875rem;
		background: #fff;
		color: #1c1815;
		box-shadow:
			0 0 0 1px rgb(40 24 12 / 7%),
			0 1.25rem 2.25rem -0.75rem rgb(40 24 12 / 38%);
	}
	.source {
		position: relative;
		display: grid;
		grid-template-columns: minmax(0, 1fr) 6.5rem;
		gap: 1rem;
		width: min(100% - 2rem, 28rem);
		margin: -3.5rem auto 0;
		padding: 1rem;
	}
	.source img {
		width: 100%;
		height: 100%;
		min-height: 5.75rem;
		border-radius: 0.5rem;
		object-fit: cover;
	}
	.label {
		font-size: 0.875rem;
		color: #6b625b;
	}
	.update {
		margin-top: 0.375rem;
		font-size: 1.125rem;
		font-weight: 500;
		line-height: 1.4;
		letter-spacing: -0.012em;
	}
	.rest {
		visibility: hidden;
	}
	ul {
		display: flex;
		align-items: start;
		gap: 1rem;
		margin-inline: calc(var(--landing-inset) * -1);
		padding: 1.25rem 1rem 3rem;
		overflow-x: auto;
		overscroll-behavior-x: contain;
		scroll-snap-type: x mandatory;
		scroll-padding-inline: 1rem;
		scrollbar-width: none;
	}
	ul:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	li {
		position: relative;
		flex: 0 0 min(66vw, 15.5rem);
		scroll-snap-align: start;
	}
	.card {
		overflow: hidden;
	}
	@media (min-width: 60rem) {
		.stage {
			height: 50rem;
		}
		.frame {
			position: absolute;
			inset: 0;
			aspect-ratio: auto;
		}
		canvas {
			position: absolute;
			display: block;
			inset: 0;
			width: 100%;
			height: 100%;
			pointer-events: none;
		}
		.source {
			position: absolute;
			top: 5%;
			left: 50%;
			margin: 0;
			translate: -50%;
		}
		ul {
			position: absolute;
			top: 31%;
			left: 50%;
			display: grid;
			grid-auto-columns: minmax(0, 1fr);
			grid-auto-flow: column;
			gap: clamp(0.75rem, 1.1vw, 1.25rem);
			width: min(100% - 2rem, 95rem);
			margin: 0;
			padding: 0;
			overflow: visible;
			transform-origin: 50% 0;
			translate: -50%;
		}
		li {
			margin-top: var(--drop);
		}
	}
	/* Four readable posts beat five tiny ones. */
	@media (min-width: 60rem) and (max-width: 79.99rem) {
		.spare {
			display: none;
		}
	}
	/* Keep these conditions in step with `pinned` in the script. */
	@media (min-width: 60rem) and (min-height: 42rem) and (prefers-reduced-motion: no-preference) and (scripting: enabled) {
		.track {
			height: 270svh;
		}
		.stage {
			position: sticky;
			top: 4.75rem;
			height: calc(100svh - 8.25rem);
		}
		.card {
			will-change: transform;
		}
	}
</style>
