<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { discordCommunityUrl, faqs } from '../../_marketing';
	import { reveal, STAGGER_MS } from '../motion/reveal';

	/** The questions that stop someone from starting a trial. */
	const asked = ['cancel', 'extra-charges', 'assistant-permissions', 'open-source', 'failed-post'];
	const shortFaqs = asked.flatMap((id) => faqs.filter((faq) => faq.id === id));
</script>

<section class="faq-section marketing-shell" aria-labelledby="faq-title">
	<div class="faq-head" use:reveal>
		<h2 id="faq-title" class="landing-title">Before you get your card out</h2>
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
		<a class="ask focus-ring" href={discordCommunityUrl} target="_blank" rel="noreferrer">
			<PlatformIcon platform="discord" class="size-5" />
			<span>Something else? Ask me on Discord</span>
			<ArrowUpRight size={20} aria-hidden="true" />
		</a>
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
	/* The last row leaves the page, so it is a link that looks like the questions above it. */
	.ask {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		min-height: 4rem;
		margin-inline: -0.75rem;
		padding: 1rem 0.75rem;
		border-radius: 0.5rem;
		font-weight: 550;
		transition: background-color 160ms var(--marketing-ease-out);
	}
	.ask span {
		flex: 1;
	}
	@media (hover: hover) and (pointer: fine) {
		.ask:hover {
			background: color-mix(in oklch, var(--muted) 70%, transparent);
		}
	}
	@media (min-width: 48rem) {
		.faq-section {
			grid-template-columns: 0.8fr 1.2fr;
		}
	}
</style>
