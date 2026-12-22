<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import { managedTrialNote } from '../../_marketing';
	import PlanCards from '../PlanCards.svelte';
	import { reveal } from '../motion/reveal';
</script>

<section
	class="pricing-preview marketing-shell section-pad"
	aria-labelledby="pricing-preview-title"
>
	<div class="section-head section-head--center" use:reveal>
		<h2 id="pricing-preview-title" class="section-heading">Three plans. Every feature.</h2>
	</div>

	<PlanCards />

	<div class="preview-foot">
		<p class="trial">{managedTrialNote}</p>
		<a class="focus-ring marketing-link" href={resolve('/pricing')}
			>Compare plans <ArrowRight aria-hidden="true" class="size-4" /></a
		>
	</div>
</section>

<style>
	h2 {
		font-size: clamp(2.25rem, 4.6vw, 4.25rem);
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.04em;
	}
	/* Shorter than section-pad: the whole section stays within one desktop screen. */
	.pricing-preview {
		padding-block: clamp(4rem, 6vw, 5.5rem) 0;
	}
	.preview-foot {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 1.5rem;
		margin-top: 1.25rem;
	}
	.trial {
		font-size: 0.9375rem;
		font-weight: 550;
	}
	@media (min-width: 64rem) {
		.preview-foot {
			justify-content: center;
		}
	}
</style>
