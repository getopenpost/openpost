<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import { planCatalog } from '@openpost/plan-catalog';
	import { reveal } from '../motion/reveal';

	const workspaces = Math.max(...planCatalog.plans.map((plan) => plan.limits.workspaces));
	const points = [
		'A separate workspace for each client',
		'Clients approve posts before they are scheduled',
		`Up to ${workspaces.toLocaleString('en-US')} client workspaces on one plan`
	];
</script>

<section class="agency-teaser marketing-shell" aria-labelledby="agency-teaser-title">
	<div class="agency-inner" use:reveal>
		<div>
			<h2 id="agency-teaser-title">Running social for clients?</h2>
			<p>Keep every client apart and get their sign-off before anything goes out.</p>
		</div>
		<ul>
			{#each points as point (point)}<li>{point}</li>{/each}
		</ul>
		<a class="focus-ring" href={resolve('/agencies')}
			>See OpenPost for agencies <ArrowRight size={16} aria-hidden="true" /></a
		>
	</div>
</section>

<style>
	.agency-teaser {
		padding-block: clamp(2rem, 4vw, 3rem);
	}
	.agency-inner {
		display: grid;
		gap: 1.25rem 3rem;
		padding-block: 1.75rem;
		border-block: 1px solid var(--border);
	}
	h2 {
		font-size: clamp(1.25rem, 2vw, 1.5rem);
		font-weight: 600;
		letter-spacing: -0.02em;
		line-height: 1.25;
	}
	p {
		max-width: 46ch;
		margin-top: 0.5rem;
		line-height: 1.6;
		color: var(--muted-foreground);
	}
	ul {
		display: grid;
		gap: 0.5rem;
		font-size: 0.9375rem;
	}
	li {
		display: flex;
		gap: 0.625rem;
		align-items: baseline;
	}
	li::before {
		flex-shrink: 0;
		width: 0.42rem;
		height: 0.42rem;
		border-radius: 0.12rem;
		background: var(--marketing-mint-ink);
		content: '';
		transform: translateY(-0.1rem);
	}
	a {
		display: inline-flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 2.75rem;
		font-weight: 550;
		text-decoration: underline;
		text-underline-offset: 0.25em;
	}
	@media (min-width: 64rem) {
		.agency-inner {
			grid-template-columns: 1.2fr 1.2fr auto;
			align-items: center;
		}
	}
</style>
