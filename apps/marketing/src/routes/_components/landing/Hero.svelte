<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Play from '@lucide/svelte/icons/play';
	import { Button } from '@openpost/ui/components/button';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';
	import {
		demoVideoUrl,
		landingPlatforms,
		managedSignupUrl,
		managedTrialNote
	} from '../../_marketing';
	import HeroAccent from '../HeroAccent.svelte';
	import HeroHorizon from '../HeroHorizon.svelte';
	import ProductTour from '../ProductTour.svelte';

	// Some marks are tiles in the canvas colour of one theme. X and Threads are black and
	// monochrome, so they invert in dark; TikTok keeps its colours and gains an edge in dark;
	// the white Lemmy and PieFed tiles gain an edge in light.
	const tileClass = new Map([
		['x', 'mark-mono'],
		['threads', 'mark-mono'],
		['tiktok', 'mark-edge-dark'],
		['lemmy', 'mark-edge-light'],
		['piefed', 'mark-edge-light']
	]);
</script>

<div class="hero-stage">
	<section class="landing-hero marketing-shell" aria-labelledby="hero-title">
		<div class="hero-intro">
			<h1 id="hero-title" class="marketing-title enter enter-solid" style="--enter-index: 0">
				You build the business.<br /><span>We’ll help you <HeroAccent>share it.</HeroAccent></span>
			</h1>
			<p class="enter enter-solid" style="--enter-index: 1">
				Turn one update into social posts. Adjust the text, media, and schedule for each account.
			</p>
			<div class="hero-actions enter" style="--enter-index: 2">
				<Button
					href={managedSignupUrl}
					size="lg"
					class="marketing-cta"
					aria-describedby="trial-terms"
					>Start your free trial <ArrowRight data-icon="inline-end" /></Button
				>
				<a href={demoVideoUrl} class="focus-ring marketing-link" target="_blank" rel="noreferrer"
					><Play size={16} aria-hidden="true" /> Watch demo</a
				>
			</div>
			<div id="trial-terms" class="trial-note enter" style="--enter-index: 3">
				{managedTrialNote}
			</div>
		</div>
		<!-- Painted from the first frame: an image that fades in from nothing delays the largest paint. -->
		<div class="tour-stage enter enter-solid" style="--enter-index: 4">
			<HeroHorizon />
			<ProductTour />
		</div>
		<div class="platform-strip">
			<div class="platform-marks" aria-label="Explore supported platforms">
				{#each landingPlatforms as platform (platform.slug)}
					<a
						href={`/platforms/${platform.slug}`}
						aria-label={`${platform.name} publishing guide`}
						title={platform.name}
						class="focus-ring"
						><PostizSocialLogo platform={platform.slug} class={tileClass.get(platform.slug)} /></a
					>
				{/each}
			</div>
			<a href="/platforms" class="focus-ring marketing-link"
				>See platform support <ArrowUpRight size={16} aria-hidden="true" /></a
			>
		</div>
	</section>
</div>

<style>
	.hero-stage {
		overflow-x: clip;
	}
	.landing-hero {
		padding-top: clamp(40px, 5vh, 64px);
	}
	.tour-stage {
		position: relative;
		isolation: isolate;
	}
	.hero-intro {
		text-align: center;
		margin-bottom: 104px;
	}
	.hero-intro h1 {
		max-width: none;
	}
	h1 span {
		color: var(--marketing-soft-ink);
	}
	.hero-intro > p {
		max-width: 46ch;
		margin: 24px auto 0;
		text-wrap: balance;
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
	.trial-note {
		margin-top: 12px;
		font-size: 13px;
		color: var(--muted-foreground);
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
		transition: transform 160ms var(--marketing-ease-out, ease-out);
	}
	.platform-marks :global(img) {
		width: 27px;
		height: 27px;
	}
	:global(.dark) .platform-marks :global(img.mark-mono) {
		filter: invert(1);
	}
	:global(.dark) .platform-marks :global(img.mark-edge-dark),
	:global(html:not(.dark)) .platform-marks :global(img.mark-edge-light) {
		border-radius: 24%;
		box-shadow: 0 0 0 1px color-mix(in oklch, var(--foreground) 30%, transparent);
	}
	.platform-marks a:active {
		transform: scale(0.97);
	}
	@media (hover: hover) {
		.platform-marks a:hover {
			transform: translateY(-2px);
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
	@media (max-width: 1040px) {
		.platform-strip {
			justify-content: center;
			gap: 12px;
		}
		.platform-marks {
			justify-content: center;
			gap: 8px;
		}
	}
	@media (max-width: 760px) {
		.hero-intro > p {
			font-size: 16px;
			line-height: 1.5;
		}
		.hero-actions {
			flex-wrap: wrap;
			gap: 8px 16px;
			margin-top: 20px;
		}
		.platform-strip {
			padding-block: 24px;
		}
	}
	@media (max-width: 380px) {
		.hero-intro h1 {
			font-size: max(1.7rem, 8.6vw);
		}
		.hero-actions :global(.marketing-cta) {
			padding-inline: 12px;
		}
		.hero-actions :global(.marketing-cta svg) {
			display: none;
		}
		.hero-actions {
			column-gap: 12px;
		}
	}
</style>
