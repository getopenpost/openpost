<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import HeroCoast from '../_components/HeroCoast.svelte';
	import PricingShowcase from '../_components/PricingShowcase.svelte';
	import { faqs } from '../_marketing';
	const pricingFaqs = faqs.filter((faq) => faq.category === 'billing');
</script>

<section class="pricing-hero marketing-shell">
	<HeroCoast view="50% 62%" />
	<h1 class="marketing-title marketing-title--compact">Every feature on every plan</h1>
</section>

<section id="plans" class="plans-section marketing-shell" aria-labelledby="plans-title">
	<div id="limits" class="scroll-mt-20">
		<h2 id="plans-title" class="sr-only">Pricing plans</h2>
	</div>
	<PricingShowcase />
</section>

<section class="purchase-faq section-pad border-t" aria-labelledby="purchase-faq-title">
	<div class="marketing-shell faq-grid">
		<h2 id="purchase-faq-title">Before you get your card out</h2>
		<div class="faq-list">
			{#each pricingFaqs as item (item.id)}
				<details>
					<summary class="focus-ring">{item.question}</summary>
					<p>{item.answer}</p>
				</details>
			{/each}
		</div>
	</div>
</section>

<section class="self-hosted-section border-t" aria-label="Self-hosted deployment">
	<div class="marketing-shell self-hosted-grid">
		<div>
			<h2>Rather host it yourself?</h2>
			<p>
				Self-hosting has <strong>no software fee</strong>, just your own server and provider APIs.
				One container, with PostgreSQL included.
			</p>
		</div>
		<a class="focus-ring" href="https://openpo.st/docs/self-hosting" data-sveltekit-reload
			>Self-hosting guide <ArrowRight aria-hidden="true" /></a
		>
	</div>
</section>

<style>
	.pricing-hero {
		position: relative;
		isolation: isolate;
		padding-block: clamp(2rem, 4vw, 2.75rem) 1.5rem;
	}
	.plans-section {
		padding-bottom: clamp(3rem, 6vw, 5rem);
		scroll-margin-top: 5rem;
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
	@media (min-width: 48rem) {
		.faq-grid {
			grid-template-columns: 1fr 1.6fr;
			gap: 4rem;
		}
	}
</style>
