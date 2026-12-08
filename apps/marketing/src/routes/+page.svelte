<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Play from '@lucide/svelte/icons/play';
	import { Button } from '@openpost/ui/components/button';
	import PostizSocialLogo from './_components/PostizSocialLogo.svelte';
	import {
		demoVideoUrl,
		faqs,
		landingPlatforms,
		managedSignupUrl,
		managedTrialNote
	} from './_marketing';
	import HeroAccent from './_components/HeroAccent.svelte';
	import HeroHorizon from './_components/HeroHorizon.svelte';
	import ProductDetails from './_components/ProductDetails.svelte';
	import ProductFeatures from './_components/ProductFeatures.svelte';
	import Resources from './_components/Resources.svelte';
	import CreatorStories from './_components/CreatorStories.svelte';
	import ProductTour from './_components/ProductTour.svelte';
	import ProofStrip from './_components/landing/ProofStrip.svelte';
	import AgencyTeaser from './_components/landing/AgencyTeaser.svelte';
	import { reveal, STAGGER_MS } from './_components/motion/reveal';

	const shortFaqs = faqs.slice(0, 4);
</script>

<div class="hero-stage">
	<section class="landing-hero marketing-shell" aria-labelledby="hero-title">
		<div class="hero-intro">
			<h1 id="hero-title" class="marketing-title enter" style="--enter-index: 0">
				You build the business.<br /><span>We’ll help you <HeroAccent>share it.</HeroAccent></span>
			</h1>
			<p class="enter" style="--enter-index: 1">
				Write posts, edit your media, and plan what goes out.<br class="desktop-break" /> One workspace
				for every channel.
			</p>
			<div class="hero-actions enter" style="--enter-index: 2">
				<Button href={managedSignupUrl} size="lg" class="landing-cta"
					>Start your free trial <ArrowRight data-icon="inline-end" /></Button
				>
				<a href={demoVideoUrl} class="focus-ring text-link" target="_blank" rel="noreferrer"
					><Play size={16} /> See it in action</a
				>
			</div>
			<div class="trial-note enter" style="--enter-index: 3">{managedTrialNote}</div>
		</div>
		<div class="tour-stage enter enter-solid" style="--enter-index: 4">
			<HeroHorizon />
			<ProductTour />
		</div>
		<div class="platform-strip enter" style="--enter-index: 5">
			<div class="platform-marks" aria-label="Explore supported platforms">
				{#each landingPlatforms as platform (platform.slug)}
					<a
						href={`/platforms/${platform.slug}`}
						aria-label={`${platform.name} publishing guide`}
						class="focus-ring"><PostizSocialLogo platform={platform.slug} /></a
					>
				{/each}
			</div>
			<a href="/platforms" class="focus-ring text-link"
				>See platform support <ArrowUpRight size={16} /></a
			>
		</div>
	</section>
</div>

<ProofStrip />

<ProductFeatures />

<AgencyTeaser />

<ProductDetails />

<Resources />

<CreatorStories />

<section class="faq-section marketing-shell section-pad" aria-labelledby="faq-title">
	<div use:reveal>
		<h2 id="faq-title" class="section-heading">A few questions.</h2>
		<a href="/faq" class="focus-ring text-link">Read the FAQ <ArrowUpRight size={17} /></a>
	</div>
	<div class="faq-list" use:reveal={{ delay: STAGGER_MS }}>
		{#each shortFaqs as item (item.question)}
			<details>
				<summary class="focus-ring">{item.question}<span aria-hidden="true">+</span></summary>
				<p>{item.answer}</p>
			</details>
		{/each}
	</div>
</section>

<style>
	.hero-stage {
		overflow-x: clip;
	}
	.landing-hero {
		padding-top: 64px;
	}
	.tour-stage {
		position: relative;
		isolation: isolate;
	}
	.hero-intro {
		text-align: center;
		margin-bottom: 96px;
	}
	.hero-intro h1 {
		max-width: none;
	}
	h1 span {
		color: var(--marketing-soft-ink);
	}
	.hero-intro > p {
		margin-top: 24px;
		font-size: 18px;
		line-height: 1.65;
		color: var(--muted-foreground);
	}
	.hero-actions {
		display: flex;
		justify-content: center;
		align-items: center;
		gap: 24px;
		margin-top: 24px;
	}
	:global(.landing-cta) {
		height: 48px;
		padding-inline: 24px;
		border-radius: 9px;
		font-size: 14px;
	}
	.trial-note {
		margin-top: 12px;
		font-size: 13px;
		color: var(--muted-foreground);
	}
	.text-link {
		color: inherit;
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		border-radius: 5px;
		font-size: 14px;
		font-weight: 550;
		text-decoration: underline;
		text-decoration-color: var(--border);
		text-underline-offset: 5px;
	}
	.text-link:hover {
		text-decoration-color: currentColor;
	}
	.platform-strip {
		display: flex;
		align-items: center;
		justify-content: space-between;
		flex-wrap: wrap;
		gap: 20px;
		padding-block: 32px 48px;
	}
	.platform-marks {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 12px;
	}
	.platform-marks a {
		display: grid;
		place-items: center;
		width: 44px;
		height: 44px;
		border-radius: 6px;
	}
	.platform-marks :global(img) {
		width: 27px;
		height: 27px;
	}
	.platform-marks a {
		transition: transform var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.platform-marks a:active {
		transform: scale(0.97);
	}
	@media (hover: hover) and (pointer: fine) {
		.platform-marks a:hover {
			transform: translateY(-2px);
		}
		.platform-marks a:hover:active {
			transform: translateY(-2px) scale(0.97);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.platform-marks a {
			transition: none;
		}
		.platform-marks a:hover,
		.platform-marks a:active {
			transform: none;
		}
	}
	.faq-section {
		display: grid;
		grid-template-columns: 0.8fr 1.2fr;
		gap: 64px;
		/* The stories above end with a full band; keep one rhythm, not two. */
		padding-top: clamp(1.5rem, 3vw, 3rem);
	}
	.faq-section .text-link {
		margin-top: 16px;
	}
	.faq-list details {
		border-bottom: 1px solid var(--border);
	}
	.faq-list details:first-child {
		border-top: 1px solid var(--border);
	}
	.faq-list summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
		min-height: 64px;
		padding: 16px 12px;
		margin-inline: -12px;
		border-radius: 8px;
		font-size: 16px;
		font-weight: 550;
		cursor: pointer;
		list-style: none;
		transition: background-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.faq-list summary::-webkit-details-marker {
		display: none;
	}
	.faq-list summary span {
		flex: none;
		font-size: 22px;
		font-weight: 400;
		line-height: 1;
		transition: transform 200ms var(--marketing-ease-out);
	}
	.faq-list details[open] summary span {
		transform: rotate(45deg);
	}
	@media (hover: hover) and (pointer: fine) {
		.faq-list summary:hover {
			background-color: color-mix(in oklch, var(--muted) 70%, transparent);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.faq-list summary span {
			transition: none;
		}
	}
	.faq-list p {
		padding-bottom: 20px;
		font-size: 15px;
		line-height: 1.7;
		color: var(--muted-foreground);
		max-width: 62ch;
	}
	@media (max-width: 760px) {
		.landing-hero {
			padding-top: 40px;
		}
		.hero-intro {
			margin-bottom: 64px;
		}
		.hero-intro > p {
			font-size: 16px;
		}
		.hero-actions {
			gap: 12px;
			flex-wrap: wrap;
		}
		/* The dither horizon rises behind the note on phones; give it a solid backing. */
		.trial-note {
			position: relative;
			z-index: 1;
			width: fit-content;
			border-radius: 999px;
			background: var(--background);
			padding: 4px 10px;
			margin-inline-start: -10px;
		}
		.platform-strip {
			justify-content: center;
			gap: 12px;
			padding-bottom: 32px;
		}
		.platform-marks {
			justify-content: center;
			gap: 8px;
		}
		.faq-section {
			grid-template-columns: minmax(0, 1fr);
			gap: 28px;
		}

		.desktop-break {
			display: none;
		}
	}
</style>
