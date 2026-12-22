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
	import HeroPlane from './HeroPlane.svelte';
	import Landscape from './Landscape.svelte';
</script>

<section class="hero" aria-labelledby="hero-title">
	<div class="intro marketing-shell">
		<h1 id="hero-title" class="enter enter-solid" style="--enter-index: 0">
			Social media scheduling for people who have other things to do
		</h1>
		<p class="lead enter enter-solid" style="--enter-index: 1">
			Write one update. OpenPost adapts it for up to {availableChannelCount} channels and schedules it
			for you.
		</p>
		<div class="actions enter" style="--enter-index: 2">
			<Button
				href={managedSignupUrl}
				variant="focal"
				size="lg"
				class="marketing-cta"
				aria-describedby="trial-terms"
			>
				Start your free trial <ArrowRight data-icon="inline-end" />
			</Button>
			<a href={demoVideoUrl} class="focus-ring watch" target="_blank" rel="noreferrer">
				<Play size={16} aria-hidden="true" /> Watch demo
			</a>
		</div>
		<p id="trial-terms" class="trial-note enter" style="--enter-index: 3">{managedTrialNote}</p>
	</div>
	<div class="stage">
		<Landscape />
		<div class="lean">
			<div class="window enter" style="--enter-index: 4"><ProductTour /></div>
		</div>
	</div>
	<HeroPlane />
</section>

<style>
	.hero {
		position: relative;
		isolation: isolate;
		overflow-x: clip;
		/* The sky runs under the navigation. */
		margin-top: -4rem;
		padding-top: 4rem;
		padding-bottom: clamp(4rem, 7vw, 6rem);
	}
	.intro {
		display: grid;
		justify-items: center;
		padding-top: clamp(2.5rem, 8vh, 5rem);
		text-align: center;
	}
	h1 {
		max-width: 22ch;
		font-size: clamp(2.375rem, 4.6vw, 4rem);
		font-weight: 550;
		line-height: 1.04;
		letter-spacing: -0.038em;
		text-wrap: balance;
	}
	.lead {
		max-width: 40ch;
		margin-top: 1.375rem;
		font-size: clamp(1.0625rem, 1.5vw, 1.25rem);
		line-height: 1.5;
		text-wrap: balance;
		color: color-mix(in oklab, var(--foreground) 78%, transparent);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 0.75rem 1.25rem;
		margin-top: 1.75rem;
	}
	.watch {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.75rem;
		padding-inline: 0.5rem;
		border-radius: 0.5rem;
		font-size: 0.9375rem;
		font-weight: 550;
	}
	.watch:hover {
		text-decoration: underline;
		text-underline-offset: 5px;
	}
	.trial-note {
		margin-top: 0.75rem;
		font-size: 0.875rem;
		color: color-mix(in oklab, var(--foreground) 80%, transparent);
	}
	/* The evening glow is brightest here. */
	:global(.dark) .trial-note {
		color: var(--foreground);
	}
	.stage {
		position: relative;
		width: min(100% - 2rem, 70rem);
		margin: clamp(4.5rem, 11vh, 7rem) auto 0;
	}
	.window :global(.product-tour) {
		border-color: color-mix(in oklab, var(--art-shade) 14%, transparent);
		box-shadow:
			0 1px 2px color-mix(in oklab, var(--art-shade) 10%, transparent),
			0 2.5rem 5rem -1.5rem color-mix(in oklab, var(--art-shade) 32%, transparent);
	}
	/* The window lies back like a desk, then stands up as it scrolls into view. */
	@supports (animation-timeline: scroll()) {
		@media (min-width: 60rem) and (prefers-reduced-motion: no-preference) {
			.lean {
				transform-origin: 50% 0;
				animation: stand-up linear both;
				animation-timeline: scroll(root);
				animation-range: 0 24rem;
			}
		}
	}
	@keyframes stand-up {
		from {
			transform: perspective(1600px) rotateX(13deg);
		}
		to {
			transform: perspective(1600px) rotateX(0deg);
		}
	}
	@media (min-width: 40rem) {
		.stage {
			width: min(100% - 3rem, 70rem);
		}
	}
</style>
