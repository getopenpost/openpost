<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import PricingShowcase from '../_components/PricingShowcase.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import HeroAccent from '../_components/HeroAccent.svelte';
	import { reveal } from '../_components/motion/reveal';
	import { resolve } from '$app/paths';
	import { planCatalog } from '@openpost/plan-catalog';
	import { faqs } from '../_marketing';
	const agencyPlan = planCatalog.plans.find((plan) => plan.id === 'agency') ?? planCatalog.plans[0];
	const pricingFaqs = faqs.filter((faq) => faq.category === 'billing');
</script>

<div class="marketing-shell">
	<PageHero align="center">
		{#snippet title()}Simple pricing.<br /><HeroAccent>Every feature.</HeroAccent>{/snippet}
	</PageHero>
</div>

<section id="plans" class="plans-section marketing-shell" aria-labelledby="plans-title">
	<div id="limits" class="scroll-mt-20"></div>
	<PricingShowcase headingId="plans-title" />
	<aside class="agency-note" aria-labelledby="agency-note-title">
		<h2 id="agency-note-title">Running client accounts?</h2>
		<p>
			Plans differ by how many workspaces and people you get. Give each client a workspace on
			{agencyPlan.name}: accounts, posts and storage limits apply to each workspace, and a client
			reviewer uses one member seat there.
		</p>
		<a class="focus-ring" href={resolve('/agencies')}
			>See OpenPost for agencies <ArrowRight aria-hidden="true" /></a
		>
	</aside>
</section>

<section class="purchase-faq section-pad border-t" aria-labelledby="purchase-faq-title">
	<div class="marketing-shell faq-grid" use:reveal>
		<h2 id="purchase-faq-title">A few things to know.</h2>
		<div class="faq-list">
			{#each pricingFaqs as item (item.id)}
				<details>
					<summary class="focus-ring">{item.question}<span aria-hidden="true">+</span></summary>
					<p>{item.answer}</p>
				</details>
			{/each}
		</div>
	</div>
</section>

<section class="self-hosted-section border-t" aria-label="Self-hosted deployment">
	<div class="marketing-shell self-hosted-grid">
		<div>
			<h2>Prefer to run it yourself?</h2>
			<p>
				Self-hosting has <strong>no software fee</strong>. You pay for your infrastructure and
				provider API use. The official image runs in one container with PostgreSQL included.
			</p>
		</div>
		<a class="focus-ring" href="https://openpo.st/docs/self-hosting" data-sveltekit-reload
			>Review self-hosting <ArrowRight aria-hidden="true" /></a
		>
	</div>
</section>

<style>
	.plans-section {
		padding-bottom: clamp(3rem, 6vw, 5rem);
		scroll-margin-top: 5rem;
	}
	.agency-note {
		display: grid;
		gap: 0.75rem;
		margin-top: 2.5rem;
		padding: 1.5rem;
		border: 1px solid var(--border);
		border-radius: 1rem;
	}
	.agency-note h2 {
		font-size: 1.125rem;
		font-weight: 600;
	}
	.agency-note p {
		max-width: 70ch;
		color: var(--muted-foreground);
		line-height: 1.7;
	}
	.agency-note a {
		display: inline-flex;
		min-height: 2.75rem;
		gap: 0.5rem;
		align-items: center;
		justify-self: start;
		font-weight: 550;
		text-decoration: underline;
		text-underline-offset: 0.25em;
	}
	.agency-note a :global(svg) {
		width: 1rem;
		height: 1rem;
	}
	.faq-grid {
		display: grid;
		gap: 2rem;
	}
	.faq-grid h2,
	.self-hosted-grid h2 {
		font-size: clamp(1.5rem, 2.5vw, 2rem);
		font-weight: 600;
		letter-spacing: -0.025em;
		line-height: 1.2;
	}
	.faq-list {
		border-top: 1px solid var(--border);
	}
	.faq-list details {
		border-bottom: 1px solid var(--border);
	}
	.faq-list summary {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 1rem;
		min-height: 3.75rem;
		padding-block: 1rem;
		cursor: pointer;
		font-weight: 550;
		list-style: none;
	}
	.faq-list details[open] summary span {
		transform: rotate(45deg);
	}
	.faq-list p {
		max-width: 65ch;
		padding-bottom: 1.5rem;
		color: var(--muted-foreground);
		font-size: 0.875rem;
		line-height: 1.7;
	}
	.self-hosted-section {
		padding-block: 3rem;
	}
	.self-hosted-grid {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 1.5rem 3rem;
	}
	.self-hosted-grid p {
		max-width: 60ch;
		margin-top: 1rem;
		color: var(--muted-foreground);
		line-height: 1.7;
	}
	.self-hosted-grid a {
		display: inline-flex;
		min-height: 2.75rem;
		gap: 0.5rem;
		align-items: center;
		font-weight: 550;
		text-decoration: underline;
		text-underline-offset: 0.25em;
	}
	.self-hosted-grid a :global(svg) {
		width: 1rem;
		height: 1rem;
	}
	@media (max-width: 47.99rem) {
		.plans-section {
			padding-top: 2.5rem;
		}
	}
	@media (min-width: 48rem) {
		.faq-grid {
			grid-template-columns: 1fr 1.6fr;
			gap: 4rem;
		}
	}
</style>
