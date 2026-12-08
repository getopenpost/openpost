<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Check from '@lucide/svelte/icons/check';
	import { managedTrialNote, selfHostedDeploymentSummary } from '../../_marketing';
	import PlanCards, { everyPlanFeatures } from '../PlanCards.svelte';
	import { reveal } from '../motion/reveal';

	// Eight short checks fit two rows of four.
	const checks = everyPlanFeatures.slice(0, 8);
</script>

<section
	class="pricing-preview marketing-shell section-pad"
	aria-labelledby="pricing-preview-title"
>
	<div class="section-head section-head--center" use:reveal>
		<h2 id="pricing-preview-title" class="section-heading">Three plans. Every feature.</h2>
		<p class="section-lead">Pick by workspaces and people. The features are the same.</p>
	</div>

	<PlanCards variant="compact" agencyLink />

	<div class="every-plan" use:reveal>
		<h3>In every plan</h3>
		<ul>
			{#each checks as item (item)}
				<li><Check aria-hidden="true" />{item}</li>
			{/each}
		</ul>
	</div>

	<div class="preview-foot">
		<p class="trial">{managedTrialNote}</p>
		<a class="focus-ring marketing-link" href={resolve('/pricing')}
			>Compare plans <ArrowRight aria-hidden="true" class="size-4" /></a
		>
		<p class="self-host">
			Prefer your own server? Self-hosting costs {selfHostedDeploymentSummary.softwareFee} in software
			fees.
			<a class="focus-ring" href={selfHostedDeploymentSummary.docsUrl} data-sveltekit-reload
				>Self-host OpenPost</a
			>
		</p>
	</div>
</section>

<style>
	/* Shorter than section-pad: the whole section stays within one desktop screen. */
	.pricing-preview {
		padding-block: clamp(4rem, 6vw, 5.5rem);
	}
	.every-plan {
		display: grid;
		gap: 0.75rem;
		margin-top: 2rem;
		padding-block: 1.25rem;
		border-block: 1px solid var(--border);
	}
	.every-plan h3 {
		font-size: 0.875rem;
		font-weight: 650;
	}
	.every-plan ul {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem 1.5rem;
	}
	.every-plan li {
		display: flex;
		gap: 0.5rem;
		align-items: flex-start;
		font-size: 0.9375rem;
		line-height: 1.45;
	}
	.every-plan :global(svg) {
		flex: none;
		width: 1rem;
		height: 1rem;
		margin-top: 0.2rem;
		color: var(--marketing-soft-ink);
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
	.self-host {
		flex-basis: 100%;
		color: var(--muted-foreground);
		font-size: 0.875rem;
		line-height: 1.6;
	}
	.self-host a {
		color: var(--foreground);
		text-decoration: underline;
		text-underline-offset: 0.2em;
	}
	@media (min-width: 64rem) {
		.every-plan {
			justify-items: center;
		}
		.every-plan ul {
			justify-content: center;
		}
		.preview-foot {
			justify-content: center;
		}
		.self-host {
			text-align: center;
		}
	}
</style>
