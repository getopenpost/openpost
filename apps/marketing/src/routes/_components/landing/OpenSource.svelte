<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Github from '@lucide/svelte/icons/github';
	import { Button } from '@openpost/ui/components/button';
	import { createFrameLoop, prefersReducedMotion } from '@openpost/dither/engine';
	import { onMount } from 'svelte';
	import { discordCommunityUrl, githubUrl, selfHostingDocsUrl } from '../../_marketing';
	import { loadStarCount } from '../GitHubStarPill.svelte';
	import { reveal } from '../motion/reveal';
	import { createStars, drawSky, type SkyView } from './sky';
	import { createWater, WATER_TOP } from './water';

	/** Trails drawn until the real count arrives. The caption only ever shows the real one. */
	const PLACEHOLDER = 1200;
	let panel: HTMLElement;
	let copy: HTMLElement;
	let coast: HTMLElement;
	let art: HTMLImageElement;
	let sea: HTMLCanvasElement;
	let sky: HTMLCanvasElement;
	let count = $state<number | null>(null);
	let wishing = $state(false);

	onMount(() => {
		const context = sky.getContext('2d');
		if (!context) return;
		const still = prefersReducedMotion();
		const water = createWater(sea, art);
		let stars = createStars(PLACEHOLDER);
		const view: SkyView = {
			time: 0,
			exposure: still ? 1 : 0,
			wish: 0,
			copy: { x: 0, y: 0, width: 1, height: 1 },
			art: { top: 0, height: 1 }
		};
		const paint = () => {
			const density = sky.width / Math.max(1, sky.clientWidth);
			context.setTransform(density, 0, 0, density, 0, 0);
			drawSky(context, stars, view, sky.clientWidth, sky.clientHeight);
		};
		const loop = createFrameLoop(
			(time, delta) => {
				view.time = time;
				// The shutter opens as the panel scrolls in and stays open.
				const box = panel.getBoundingClientRect();
				const seen = Math.min(1, Math.max(0, (innerHeight - box.top) / (innerHeight * 0.95)));
				if (!still)
					view.exposure += (Math.max(view.exposure, seen) - view.exposure) * Math.min(1, delta * 3);
				view.wish = wishing
					? Math.min(1, view.wish + (still ? 1 : delta / 0.9))
					: Math.max(0, view.wish - (still ? 1 : delta * 3));
				paint();
				water?.draw(time);
			},
			{ target: panel, fps: 40 }
		);
		const resized = new ResizeObserver(() => {
			const density = Math.min(2, devicePixelRatio || 1);
			sky.width = Math.round(sky.clientWidth * density);
			sky.height = Math.round(sky.clientHeight * density);
			view.copy = {
				x: copy.offsetLeft,
				y: copy.offsetTop,
				width: copy.offsetWidth,
				height: copy.offsetHeight
			};
			view.art = { top: coast.offsetTop, height: coast.offsetHeight };
			paint();
			fill();
		});
		/** The sea waits for its picture. Until then the engraving shows its own still water. */
		const fill = () => {
			if (!art.complete || !art.naturalWidth) return;
			water?.resize(coast.offsetWidth, coast.offsetHeight, Math.min(2, devicePixelRatio || 1));
			water?.draw(view.time);
		};
		resized.observe(panel);
		art.addEventListener('load', fill);
		let gone = false;
		void loadStarCount().then((value) => {
			if (gone || !value) return;
			count = value;
			stars = createStars(value);
			paint();
		});
		return () => {
			gone = true;
			loop.destroy();
			resized.disconnect();
			art.removeEventListener('load', fill);
		};
	});
</script>

<section class="open-source" aria-labelledby="open-source-title">
	<div class="panel dark" bind:this={panel}>
		<canvas class="sky" bind:this={sky} aria-hidden="true"></canvas>
		<div class="copy" bind:this={copy} use:reveal>
			<h2 id="open-source-title" class="landing-title">
				Open source, if you ever want to run it yourself
			</h2>
			<p>We host it for you. The same code is yours to take whenever you like.</p>
			<div class="actions">
				<Button
					href={githubUrl}
					target="_blank"
					rel="noreferrer"
					size="lg"
					class="marketing-cta"
					onpointerenter={() => (wishing = true)}
					onpointerleave={() => (wishing = false)}
					onfocus={() => (wishing = true)}
					onblur={() => (wishing = false)}
				>
					<Github aria-hidden="true" /> Star on GitHub
				</Button>
				<a class="focus-ring marketing-link" href={selfHostingDocsUrl}>Self-hosting guide</a>
				<a
					class="focus-ring marketing-link"
					href={discordCommunityUrl}
					target="_blank"
					rel="noreferrer">Join Discord <ArrowUpRight size={16} aria-hidden="true" /></a
				>
			</div>
		</div>
		<div class="coast" bind:this={coast}>
			<img
				bind:this={art}
				src="/assets/marketing/coast-engraving.webp"
				srcset="/assets/marketing/coast-engraving-1344.webp 1344w, /assets/marketing/coast-engraving.webp 2688w"
				sizes="100vw"
				alt=""
				width="2688"
				height="1512"
				loading="lazy"
			/>
			<canvas class="sea" bind:this={sea} style:top="{WATER_TOP * 100}%" aria-hidden="true"
			></canvas>
		</div>
		{#if count}
			<p class="count">
				<strong>{(count + (wishing ? 1 : 0)).toLocaleString('en')}</strong>
				<span>{wishing ? 'with yours' : 'GitHub stars, one trail each'}</span>
			</p>
		{/if}
	</div>
</section>

<style>
	.open-source {
		padding-inline: var(--landing-inset);
	}
	.panel {
		position: relative;
		isolation: isolate;
		overflow: clip;
		border-radius: var(--landing-radius);
		background: #0c0c0a;
		color: #fff6ea;
	}
	.coast {
		position: relative;
		width: 150%;
		/* The sky above the cliffs is empty, so the words can use it. */
		margin-top: -22%;
		mix-blend-mode: lighten;
	}
	.coast img {
		display: block;
		width: 100%;
		height: auto;
	}
	.sea {
		position: absolute;
		inset-inline: 0;
		width: 100%;
		height: 25.5%;
	}
	.copy {
		position: relative;
		z-index: 1;
		padding: clamp(3rem, 12vw, 4.5rem) 1.5rem 0;
	}
	.sky {
		position: absolute;
		z-index: -1;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	.count {
		position: absolute;
		z-index: 1;
		inset: auto 1.25rem 1rem auto;
		display: grid;
		justify-items: end;
	}
	/* Calm water behind the words. */
	.count::before {
		position: absolute;
		z-index: -1;
		inset: -2.5rem -4rem -3rem;
		background: radial-gradient(closest-side, #0c0c0a 45%, transparent);
		content: '';
	}
	.count strong {
		font-size: clamp(2rem, 4vw, 3.5rem);
		font-weight: 550;
		line-height: 1;
		letter-spacing: -0.035em;
		font-variant-numeric: tabular-nums;
	}
	.count span {
		margin-top: 0.375rem;
		font-size: 0.9375rem;
		color: #cfc4b8;
	}
	.copy p {
		max-width: 34ch;
		margin-top: 1rem;
		font-size: clamp(1.0625rem, 1.3vw, 1.1875rem);
		line-height: 1.55;
		color: #cfc4b8;
		text-wrap: pretty;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1.5rem;
		margin-top: 1.75rem;
	}
	.actions :global(.marketing-link) {
		text-decoration-color: rgb(255 246 234 / 35%);
	}
	@media (min-width: 60rem) {
		.panel {
			aspect-ratio: 1.82;
		}
		.coast {
			position: absolute;
			z-index: -1;
			inset: auto 0 0;
			width: 100%;
			margin: 0;
		}
		.count {
			inset: auto clamp(2rem, 6vw, 6rem) clamp(1.5rem, 3.4vw, 3.5rem) auto;
		}
		/* The cliffs fall away to the right, which leaves that sky for the words. */
		.copy {
			position: absolute;
			inset: clamp(3rem, 5.5vw, 6rem) clamp(2rem, 6vw, 6rem) auto auto;
			width: min(46%, 38rem);
			padding: 0;
		}
	}
</style>
