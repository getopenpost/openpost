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
				<summary class="focus-ring">{item.question}<span aria-hidden="true">+</span></summary>
				<p>{item.answer}</p>
			</details>
		{/each}
	</div>
	<aside class="ask" aria-labelledby="ask-title" use:reveal={{ delay: 2 * STAGGER_MS }}>
		<h3 id="ask-title">Still deciding? Ask your AI.</h3>
		<p>
			Each button opens a new chat that reads our llms.txt and says whether OpenPost fits you, and
			where it does not.
		</p>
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
	.ask p {
		font-size: 16px;
		line-height: 1.6;
		color: var(--muted-foreground);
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
	.faq-list details {
		border-bottom: 1px solid var(--border);
	}
	.faq-list details:first-child {
		border-top: 1px solid var(--border);
	}
	.faq-list summary {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 20px;
		min-height: 64px;
		padding: 16px 12px;
		margin-inline: -12px;
		border-radius: 8px;
		font-size: 16px;
		font-weight: 550;
		cursor: pointer;
		list-style: none;
		transition: background-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.faq-list summary::-webkit-details-marker {
		display: none;
	}
	.faq-list summary span {
		flex: none;
		font-size: 22px;
		font-weight: 400;
		line-height: 1;
		transition: transform 200ms var(--marketing-ease-out);
	}
	.faq-list details[open] summary span {
		transform: rotate(45deg);
	}
	@media (hover: hover) and (pointer: fine) {
		.faq-list summary:hover {
			background-color: color-mix(in oklch, var(--muted) 70%, transparent);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.faq-list summary span {
			transition: none;
		}
	}
	.faq-list p {
		padding-bottom: 20px;
		font-size: 15px;
		line-height: 1.7;
		color: var(--muted-foreground);
		max-width: 62ch;
	}
	@media (max-width: 760px) {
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
