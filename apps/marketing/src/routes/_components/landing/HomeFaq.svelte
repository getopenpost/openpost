<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import { faqs } from '../../_marketing';
	import { reveal, STAGGER_MS } from '../motion/reveal';

	const shortFaqs = faqs.slice(0, 4);
</script>

<section class="faq-section marketing-shell" aria-labelledby="faq-title">
	<div class="faq-head" use:reveal>
		<h2 id="faq-title" class="landing-title">Questions people ask first</h2>
		<a href={resolve('/faq')} class="focus-ring marketing-link"
			>Read all FAQs <ArrowRight size={16} aria-hidden="true" /></a
		>
	</div>
	<div class="faq-list" use:reveal={{ delay: STAGGER_MS }}>
		{#each shortFaqs as item (item.question)}
			<details>
				<summary class="focus-ring">{item.question}</summary>
				<p>{item.answer}</p>
			</details>
		{/each}
	</div>
</section>

<style>
	.faq-section {
		display: grid;
		gap: 1.75rem 4rem;
	}
	.marketing-link {
		margin-top: 0.75rem;
	}
	@media (min-width: 48rem) {
		.faq-section {
			grid-template-columns: 0.8fr 1.2fr;
		}
	}
</style>
