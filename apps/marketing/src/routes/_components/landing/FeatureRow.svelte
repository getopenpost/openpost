<script lang="ts" module>
	export type FeatureCapture = {
		light: string;
		dark: string;
		lightSrcset?: string;
		darkSrcset?: string;
		alt: string;
		width: number;
		height: number;
		/** The region of the capture to show on desktop, in source pixels. */
		crop: FeatureCrop;
		/** The same for phones, where the panel is narrower. */
		mobileCrop: FeatureCrop;
	};

	/**
	 * A rectangle of the capture, chosen so each closed edge falls on a natural boundary.
	 * `open` names the one edge that runs off the panel: `bottom` ends flush with the panel,
	 * `right` runs off the right side behind a short fade, `none` frames the whole region.
	 */
	export type FeatureCrop = {
		x: number;
		y: number;
		w: number;
		h: number;
		open: 'bottom' | 'right' | 'none';
	};
</script>

<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Check from '@lucide/svelte/icons/check';
	import { ditherSurface } from '@openpost/dither';
	import ThemeImage from '../ThemeImage.svelte';
	import { reveal, STAGGER_MS } from '../motion/reveal';

	let {
		id,
		title,
		text,
		points,
		href,
		link,
		tone,
		flip = false,
		wide = false,
		capture
	}: {
		id: string;
		title: string;
		text: string;
		points: readonly string[];
		href: string;
		link: string;
		tone: 'mint' | 'blue' | 'lilac';
		flip?: boolean;
		/** Give the capture more of the row, for wide captures that must stay whole. */
		wide?: boolean;
		capture: FeatureCapture;
	} = $props();

	const pct = (value: number) => `${+(value * 100).toFixed(3)}%`;
	const cropVars = (crop: FeatureCrop, prefix: string) => [
		`--${prefix}ar: ${crop.w} / ${crop.h}`,
		`--${prefix}iw: ${pct(capture.width / crop.w)}`,
		`--${prefix}l: ${pct(-crop.x / crop.w)}`,
		`--${prefix}t: ${pct(-crop.y / crop.h)}`
	];
	const cropStyle = $derived(
		[...cropVars(capture.crop, ''), ...cropVars(capture.mobileCrop, 'm')].join('; ')
	);
	// Rendered image width: about 640px of window on desktop, 330px on phones.
	const sizes = $derived(
		`(max-width: 760px) ${Math.round((330 * capture.width) / capture.mobileCrop.w)}px, ${Math.round((640 * capture.width) / capture.crop.w)}px`
	);
</script>

<article {id} class="feature-row" class:flip class:wide aria-labelledby="{id}-title">
	<div class="copy" use:reveal>
		<h3 id="{id}-title">{title}</h3>
		<p>{text}</p>
		<ul>
			{#each points as point (point)}
				<li><Check size={18} aria-hidden="true" />{point}</li>
			{/each}
		</ul>
		<a class="focus-ring marketing-link" {href} data-sveltekit-reload
			>{link} <ArrowUpRight size={17} aria-hidden="true" /></a
		>
	</div>
	<div
		class="visual {tone} open-{capture.crop.open} m-open-{capture.mobileCrop.open}"
		data-dither-panel
		use:ditherSurface
		use:reveal={{ delay: STAGGER_MS }}
	>
		<div class="window" style={cropStyle}>
			<ThemeImage
				lightSrc={capture.light}
				darkSrc={capture.dark}
				lightSrcset={capture.lightSrcset}
				darkSrcset={capture.darkSrcset}
				sizes={capture.lightSrcset ? sizes : undefined}
				alt={capture.alt}
				width={capture.width}
				height={capture.height}
				loading="lazy"
			/>
		</div>
	</div>
</article>

<style>
	.feature-row {
		scroll-margin-top: 6rem;
		display: grid;
		grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
		align-items: center;
		gap: clamp(40px, 6vw, 88px);
	}
	.feature-row.flip {
		grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
	}
	.feature-row.flip .copy {
		order: 2;
	}
	h3 {
		font-size: clamp(30px, 3vw, 42px);
		font-weight: 550;
		line-height: 1.1;
		letter-spacing: -0.032em;
		text-wrap: balance;
	}
	p {
		margin-top: 16px;
		max-width: 44ch;
		text-wrap: pretty;
		color: var(--muted-foreground);
		font-size: 17px;
		line-height: 1.6;
	}
	ul {
		display: grid;
		gap: 10px;
		margin: 20px 0 8px;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: start;
		gap: 10px;
		font-size: 16px;
		line-height: 1.45;
	}
	li :global(svg) {
		flex: none;
		margin-top: 2px;
		color: var(--marketing-mint-ink);
	}
	.feature-row.wide {
		grid-template-columns: minmax(0, 4fr) minmax(0, 8fr);
	}
	.feature-row.wide.flip {
		grid-template-columns: minmax(0, 8fr) minmax(0, 4fr);
	}
	.visual {
		--pad: clamp(24px, 3.5vw, 44px);
		--line: 1px solid color-mix(in oklab, currentColor 20%, transparent);
		--fade: 64px;
		position: relative;
		display: flex;
		flex-direction: column;
		justify-content: center;
		overflow: hidden;
		border-radius: 20px;
	}
	.mint {
		background-color: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.blue {
		background-color: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.lilac {
		background-color: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	/* A window onto one region of the capture. Its closed edges sit on natural boundaries. */
	.window {
		position: relative;
		z-index: 1;
		width: 100%;
		overflow: hidden;
		border: var(--line);
		border-radius: 12px;
		background: var(--background);
		box-shadow: 0 1.5rem 4rem color-mix(in oklch, var(--foreground) 10%, transparent);
	}
	.window :global(img) {
		position: absolute;
		display: block;
		max-width: none;
		height: auto;
	}
	@media (min-width: 761px) {
		.window {
			aspect-ratio: var(--ar);
		}
		.window :global(img) {
			top: var(--t);
			left: var(--l);
			width: var(--iw);
		}
		.open-bottom {
			justify-content: end;
			padding: var(--pad) var(--pad) 0;
		}
		.open-bottom .window {
			border-bottom: 0;
			border-radius: 12px 12px 0 0;
		}
		.open-right {
			padding: var(--pad) 0 var(--pad) var(--pad);
		}
		.open-right .window {
			border-right: 0;
			border-radius: 12px 0 0 12px;
			mask-image: linear-gradient(to right, #000 calc(100% - var(--fade)), transparent);
		}
		.open-none {
			--pad: 24px;
			min-height: 320px;
			padding: var(--pad);
		}
	}
	@media (max-width: 760px) {
		.feature-row,
		.feature-row.flip,
		.feature-row.wide,
		.feature-row.wide.flip {
			grid-template-columns: minmax(0, 1fr);
			gap: 20px;
		}
		.feature-row.flip .copy {
			order: 0;
		}
		h3 {
			font-size: 30px;
		}
		p {
			margin-top: 12px;
			font-size: 16px;
		}
		ul {
			gap: 8px;
			margin-top: 16px;
		}
		.visual {
			--pad: 20px;
			--fade: 48px;
			border-radius: 16px;
		}
		.window {
			aspect-ratio: var(--mar);
		}
		.window :global(img) {
			top: var(--mt);
			left: var(--ml);
			width: var(--miw);
		}
		.m-open-bottom {
			justify-content: end;
			padding: var(--pad) var(--pad) 0;
		}
		.m-open-bottom .window {
			border-bottom: 0;
			border-radius: 10px 10px 0 0;
		}
		.m-open-right {
			padding: var(--pad) 0 var(--pad) var(--pad);
		}
		.m-open-right .window {
			border-right: 0;
			border-radius: 10px 0 0 10px;
			mask-image: linear-gradient(to right, #000 calc(100% - var(--fade)), transparent);
		}
		.m-open-none {
			--pad: 16px;
			min-height: 200px;
			padding: var(--pad);
		}
	}
</style>
