<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Play from '@lucide/svelte/icons/play';
	import { Button } from '@openpost/ui/components/button';
	import {
		availableChannelCount,
		demoVideoUrl,
		managedSignupUrl,
		managedTrialNote
	} from '../../_marketing';
	import ProductTour from '../ProductTour.svelte';
	import HeroScene from './HeroScene.svelte';

	let intro = $state<HTMLElement>();
	let introHeight = $state(500);
	let roll = $state(0);
	let viewport = $state(1440);
	const compact = $derived(viewport < 960);
	// The waterline sits in the gap between the signup action and the product window.
	const horizon = $derived(introHeight + (compact ? 170 : 24));
</script>

<svelte:window bind:innerWidth={viewport} />

<section class="hero" aria-labelledby="hero-title">
	<div class="night dark" style:--night="{horizon + 300}px"><HeroScene {horizon} {roll} /></div>
	<div class="intro marketing-shell dark" bind:this={intro} bind:clientHeight={introHeight}>
		<h1 id="hero-title" class="enter enter-solid" style="--enter-index: 0">
			You build it.<br />We post it.
		</h1>
		<p class="lead enter enter-solid" style="--enter-index: 1">
			Write one update. OpenPost fits it to {availableChannelCount} channels, then schedules and publishes
			it.
		</p>
		<div class="actions enter" style="--enter-index: 2">
			<span onpointerenter={() => (roll += 1)} role="presentation">
				<Button
					href={managedSignupUrl}
					variant="focal"
					size="lg"
					class="marketing-cta hero-cta"
					aria-describedby="trial-terms"
				>
					Start your free trial <ArrowRight data-icon="inline-end" />
				</Button>
			</span>
			<a href={demoVideoUrl} class="focus-ring marketing-link" target="_blank" rel="noreferrer">
				<Play size={16} aria-hidden="true" /> Watch demo
			</a>
		</div>
		<p id="trial-terms" class="trial-note enter" style="--enter-index: 3">{managedTrialNote}</p>
	</div>
	<div class="stage marketing-shell">
		<div class="window"><ProductTour /></div>
	</div>
</section>

<style>
	.hero {
		position: relative;
		isolation: isolate;
		overflow-x: clip;
	}
	/* A window onto the night, in both schemes. */
	.night {
		position: absolute;
		z-index: -1;
		inset: 0 var(--landing-inset) auto;
		height: var(--night);
		overflow: clip;
		border-radius: var(--landing-radius);
		background: #0a0d17;
	}
	.intro {
		padding-top: clamp(3rem, 10vh, 7rem);
		color: #fff4e0;
	}
	/* The panel is inset, so the words step in from its edge. */
	@media (max-width: 959px) {
		.intro > :global(*) {
			margin-inline: 0.75rem;
		}
	}
	h1 {
		font-size: clamp(3.25rem, 8.4vw, 7.25rem);
		font-weight: 600;
		line-height: 0.94;
		letter-spacing: -0.045em;
	}
	.lead {
		max-width: 36ch;
		margin-top: 1.5rem;
		font-size: clamp(1.0625rem, 1.5vw, 1.25rem);
		line-height: 1.5;
		text-wrap: balance;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.75rem 1.5rem;
		margin-top: 1.75rem;
	}
	.trial-note {
		margin-top: 0.75rem;
		font-size: 0.875rem;
	}
	.stage {
		padding-top: 7.5rem;
		padding-bottom: 6rem;
		perspective: 1600px;
	}
	/* The product window leans back like a deck and stands up as it scrolls into view. */
	@supports (animation-timeline: scroll()) {
		@media (min-width: 960px) and (prefers-reduced-motion: no-preference) {
			.window {
				transform-origin: 50% 0;
				animation: stand-up linear both;
				animation-timeline: scroll(root);
				animation-range: 0 26rem;
			}
		}
	}
	@keyframes stand-up {
		from {
			transform: rotateX(16deg) scale(0.965);
		}
		to {
			transform: none;
		}
	}
	@media (max-width: 959px) {
		.stage {
			padding-top: 17rem;
		}
	}
</style>
