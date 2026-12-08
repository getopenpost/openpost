<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Play from '@lucide/svelte/icons/play';
	import { Button } from '@openpost/ui/components/button';
	import GitHubStarPill from '../GitHubStarPill.svelte';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';
	import {
		demoVideoUrl,
		landingPlatforms,
		managedSignupUrl,
		managedTrialNote,
		availableChannelCount
	} from '../../_marketing';
	import HeroAccent from '../HeroAccent.svelte';
	import { ditherSurface } from '@openpost/dither';
	import WriteOnce from './WriteOnce.svelte';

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
			<p class="lead enter enter-solid" style="--enter-index: 1">
				Write a post once, fit it to each channel, and schedule your whole week from one place.
			</p>
			<div class="hero-actions enter" style="--enter-index: 2">
				<Button href={managedSignupUrl} size="lg" class="marketing-cta"
					>Start your free trial <ArrowRight data-icon="inline-end" /></Button
				>
				<a href={demoVideoUrl} class="focus-ring marketing-link" target="_blank" rel="noreferrer"
					><Play size={16} aria-hidden="true" /> See it in action</a
				>
			</div>
			<div class="proof enter" style="--enter-index: 3">
				<p class="proof-line">
					<span>{managedTrialNote}</span>
					<span class="dot" aria-hidden="true"></span>
					<span class="open-source"><GitHubStarPill label="Open source on GitHub" /></span>
				</p>
				<div class="channels">
					<a href="/platforms" class="focus-ring channel-count">{availableChannelCount} channels</a>
					<div class="platform-marks" aria-label="Explore supported platforms">
						{#each landingPlatforms as platform (platform.slug)}
							<a
								href={`/platforms/${platform.slug}`}
								aria-label={`${platform.name} publishing guide`}
								title={platform.name}
								class="focus-ring"
								><PostizSocialLogo
									platform={platform.slug}
									class={tileClass.get(platform.slug)}
								/></a
							>
						{/each}
					</div>
				</div>
			</div>
		</div>
		<!-- Painted from the first frame: text that fades in from nothing is not counted as the largest paint. -->
		<div class="demo-stage enter enter-solid" style="--enter-index: 4">
			<div class="stage-band" data-dither-panel use:ditherSurface aria-hidden="true"></div>
			<WriteOnce />
		</div>
	</section>
</div>

<style>
	.hero-stage {
		overflow-x: clip;
	}
	.landing-hero {
		padding-top: 40px;
		padding-bottom: 72px;
	}
	.hero-intro {
		display: flex;
		flex-direction: column;
		align-items: center;
		text-align: center;
		margin-bottom: 48px;
	}
	.hero-intro h1 {
		max-width: none;
	}
	h1 span {
		color: var(--marketing-soft-ink);
	}
	.lead {
		max-width: 36rem;
		margin-top: 20px;
		font-size: 18px;
		line-height: 1.6;
		color: var(--muted-foreground);
		text-wrap: balance;
	}
	.hero-actions {
		display: flex;
		justify-content: center;
		align-items: center;
		flex-wrap: wrap;
		gap: 12px 24px;
		margin-top: 28px;
	}
	.proof {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 6px;
		margin-top: 16px;
		font-size: 14px;
		color: var(--muted-foreground);
	}
	.proof-line {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		align-items: center;
		gap: 6px 12px;
	}
	.dot {
		width: 3px;
		height: 3px;
		border-radius: 50%;
		background: currentColor;
	}
	/* The shared pill is a bordered button by default; here it reads as one item of the line. */
	.open-source :global(a) {
		min-height: 36px;
		padding-inline: 0;
		border: 0;
		color: var(--foreground);
		font-weight: 550;
		text-decoration: underline;
		text-decoration-color: var(--border);
		text-underline-offset: 4px;
	}
	.open-source :global(a:hover) {
		text-decoration-color: currentColor;
	}
	.channels {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		align-items: center;
		gap: 4px 10px;
	}
	.channel-count {
		display: inline-flex;
		align-items: center;
		min-height: 36px;
		border-radius: 5px;
		color: var(--foreground);
		font-weight: 550;
		text-decoration: underline;
		text-decoration-color: var(--border);
		text-underline-offset: 4px;
	}
	.channel-count:hover {
		text-decoration-color: currentColor;
	}
	.platform-marks {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
	}
	.platform-marks a {
		display: grid;
		place-items: center;
		width: 30px;
		height: 36px;
		border-radius: 6px;
		transition: transform var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.platform-marks :global(img) {
		width: 18px;
		height: 18px;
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
	@media (hover: hover) and (pointer: fine) {
		.platform-marks a:hover {
			transform: translateY(-2px);
		}
		.platform-marks a:hover:active {
			transform: translateY(-2px) scale(0.97);
		}
	}
	@media (pointer: coarse) {
		.platform-marks {
			max-width: calc(7 * 44px);
		}
		.platform-marks a {
			width: 44px;
			height: 44px;
		}
		.open-source :global(a),
		.channel-count {
			min-height: 44px;
		}
	}
	.demo-stage {
		position: relative;
		isolation: isolate;
	}
	/* A full-bleed tinted stage that the demo stands on, from its upper third to the hero's end. */
	.stage-band {
		position: absolute !important;
		z-index: -1;
		top: 160px;
		bottom: -72px;
		left: 50%;
		width: 100vw;
		transform: translateX(-50%);
		background: var(--marketing-blue);
		color: var(--marketing-blue-ink);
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
	@media (max-width: 760px) {
		.landing-hero {
			padding-top: 32px;
			padding-bottom: 48px;
		}
		.stage-band {
			top: 120px;
			bottom: -48px;
		}
		.hero-intro {
			margin-bottom: 40px;
		}
		.lead {
			font-size: 17px;
		}
		.proof {
			font-size: 13px;
		}
		.proof-line {
			flex-direction: column;
			gap: 0;
		}
		.dot {
			display: none;
		}
	}
</style>
