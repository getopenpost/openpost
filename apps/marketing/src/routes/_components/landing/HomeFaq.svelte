<script lang="ts">
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import { faqs } from '../../_marketing';
	import { reveal, STAGGER_MS } from '../motion/reveal';

	const shortFaqs = faqs.slice(0, 4);

	// The site publishes an agent-readable index at /llms.txt (scripts/generate-agent-surfaces.mjs).
	const askPrompt =
		'I am deciding whether OpenPost (https://openpo.st) fits how I post to social media. ' +
		'Read https://openpo.st/llms.txt and the pages it links to. Then ask me about my situation ' +
		'and tell me whether OpenPost fits it, including where it does not.';
	const q = encodeURIComponent(askPrompt);
	const assistants = [
		{ name: 'ChatGPT', href: `https://chatgpt.com/?q=${q}` },
		{ name: 'Claude', href: `https://claude.ai/new?q=${q}` },
		{ name: 'Perplexity', href: `https://www.perplexity.ai/search?q=${q}` }
	];
</script>

<section class="faq-section marketing-shell section-pad" aria-labelledby="faq-title">
	<div class="faq-head" use:reveal>
		<h2 id="faq-title" class="section-heading">A few questions.</h2>
		<a href="/faq" class="focus-ring text-link">Read the FAQ <ArrowUpRight size={17} /></a>
	</div>
	<div class="faq-list" use:reveal={{ delay: STAGGER_MS }}>
		{#each shortFaqs as item (item.question)}
			<details>
				<summary class="focus-ring">{item.question}</summary>
				<p>{item.answer}</p>
			</details>
		{/each}
	</div>
	<aside class="ask" aria-labelledby="ask-title" use:reveal={{ delay: 2 * STAGGER_MS }}>
		<h3 id="ask-title">Still deciding? Ask your AI.</h3>
		<div class="ask-links">
			{#each assistants as assistant (assistant.name)}
				<a class="focus-ring ask-link" href={assistant.href} target="_blank" rel="noreferrer">
					<Sparkles size={16} aria-hidden="true" />
					{assistant.name}<span class="sr-only"> (opens in a new tab)</span>
				</a>
			{/each}
		</div>
	</aside>
</section>

<style>
	h2 {
		font-size: clamp(2.25rem, 4.6vw, 4.25rem);
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.04em;
	}
	.text-link {
		color: inherit;
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		border-radius: 5px;
		font-size: 14px;
		font-weight: 550;
		text-decoration: underline;
		text-decoration-color: var(--border);
		text-underline-offset: 5px;
	}
	.text-link:hover {
		text-decoration-color: currentColor;
	}
	.faq-section {
		display: grid;
		grid-template-columns: 0.8fr 1.2fr;
		grid-template-areas:
			'head list'
			'ask list';
		grid-template-rows: auto 1fr;
		column-gap: 64px;
		row-gap: 40px;
	}
	.faq-section .text-link {
		margin-top: 16px;
	}
	.faq-head {
		grid-area: head;
	}
	.faq-list {
		grid-area: list;
	}
	.ask {
		grid-area: ask;
		align-self: start;
		display: grid;
		gap: 12px;
		max-width: 26rem;
		border-radius: 14px;
		background: var(--marketing-section);
		border: 1px solid var(--border);
		padding: 24px;
	}
	.ask h3 {
		font-size: 19px;
		font-weight: 600;
		letter-spacing: -0.02em;
	}
	.ask-links {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-top: 4px;
	}
	.ask-link {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		border: 1px solid var(--border);
		border-radius: 9px;
		background: var(--card);
		padding-inline: 14px;
		font-size: 15px;
		font-weight: 550;
		transition: background-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	@media (hover: hover) and (pointer: fine) {
		.ask-link:hover {
			background-color: var(--muted);
		}
	}
	@media (max-width: 760px) {
		.section-heading {
			font-size: min(2rem, 17vw);
		}
		.faq-section {
			grid-template-columns: minmax(0, 1fr);
			grid-template-areas:
				'head'
				'list'
				'ask';
			grid-template-rows: auto;
			gap: 28px;
		}
		.ask {
			max-width: none;
			padding: 20px;
		}
	}
</style>
