<script lang="ts">
	import HeroAccent from '../_components/HeroAccent.svelte';
	import PageHero from '../_components/PageHero.svelte';
	import { reveal } from '../_components/motion/reveal';
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { ArrowRight, ExternalLink, Mail, MessageCircle, Search } from '@lucide/svelte';
	import {
		discordCommunityUrl,
		faqCategories,
		faqs,
		supportEmail,
		supportMailUrl
	} from '../_marketing';

	let ready = $state(false);
	let query = $state('');
	onMount(() => {
		ready = true;
	});
	const terms = $derived(query.toLowerCase().split(/\s+/).filter(Boolean));
	function matches(item: (typeof faqs)[number]) {
		const text = `${item.question} ${item.answer}`.toLowerCase();
		return terms.every((term) => text.includes(term));
	}
	const matchCount = $derived(faqs.filter(matches).length);

	function isExternal(href: string) {
		return href.startsWith('https://');
	}

	function linkAttributes(href: string) {
		// SAFETY: Marketing links are maintained route literals or absolute external URLs.
		return { href: href.startsWith('/') ? resolve(href as '/') : href };
	}
</script>

<div class="marketing-shell">
	<PageHero
		align="start"
		lead="Getting started, making content, and choosing a plan. Here’s what people want to know."
	>
		{#snippet title()}A few <HeroAccent>answers.</HeroAccent>{/snippet}
	</PageHero>
</div>

<section class="faq-body" aria-labelledby="faq-answers-title">
	<div class="marketing-shell faq-layout">
		<h2 id="faq-answers-title" class="sr-only">OpenPost questions and answers</h2>
		<nav class="faq-index" aria-label="FAQ topics">
			<p>Jump to a topic</p>
			<ul>
				{#each faqCategories as category (category.id)}
					<li>
						<a class="focus-ring" href={`#${category.id}`}
							>{category.label}<span class="topic-count"
								>{faqs.filter((faq) => faq.category === category.id).length}</span
							></a
						>
					</li>
				{/each}
			</ul>
		</nav>
		<div class="faq-main">
			<!-- Filtering needs JavaScript; without it the field stays hidden and every answer shows. -->
			<div class="faq-search" hidden={!ready}>
				<Search aria-hidden="true" />
				<input
					class="focus-ring"
					type="search"
					aria-label="Search questions"
					placeholder="Search questions, for example “trial” or “Instagram”"
					bind:value={query}
				/>
				{#if terms.length}
					<p class="search-status" role="status">
						{matchCount}
						{matchCount === 1 ? 'question matches' : 'questions match'}
					</p>
				{/if}
			</div>
			<div class="faq-groups">
				{#each faqCategories as category (category.id)}
					{@const categoryFaqs = faqs.filter((faq) => faq.category === category.id)}
					<section
						id={category.id}
						class="faq-group scroll-mt-28"
						aria-labelledby={`${category.id}-title`}
						hidden={!categoryFaqs.some(matches)}
					>
						<div class="faq-group-heading">
							<h3 id={`${category.id}-title`}>{category.label}</h3>
							<p>{category.description}</p>
						</div>
						<div class="faq-list">
							{#each categoryFaqs as item (item.id)}
								<details id={item.id} class="group scroll-mt-28" hidden={!matches(item)}>
									<summary class="focus-ring">
										<span>{item.question}</span>
										<span class="summary-mark" aria-hidden="true">+</span>
									</summary>
									<div class="faq-answer">
										<p>{item.answer}</p>
										<a
											class="focus-ring"
											{...linkAttributes(item.learnMore.href)}
											target={isExternal(item.learnMore.href) ? '_blank' : undefined}
											rel={isExternal(item.learnMore.href) ? 'noreferrer' : undefined}
										>
											{item.learnMore.label}
											{#if isExternal(item.learnMore.href)}<ExternalLink
													aria-hidden="true"
												/>{:else}<ArrowRight aria-hidden="true" />{/if}
										</a>
									</div>
								</details>
							{/each}
						</div>
					</section>
				{/each}
				{#if terms.length && !matchCount}
					<div class="no-match">
						<h3>No question matches “{query.trim()}”.</h3>
						<p>Try another word, or ask us below.</p>
						<button class="focus-ring" type="button" onclick={() => (query = '')}
							>Show every question</button
						>
					</div>
				{/if}
			</div>
		</div>
	</div>
</section>

<section class="contact-section marketing-shell" aria-labelledby="faq-contact-title" use:reveal>
	<div class="contact-card grid gap-10 lg:grid-cols-[0.72fr_1.28fr] lg:items-center">
		<div>
			<h2 id="faq-contact-title" class="text-3xl font-semibold tracking-[-0.035em] text-balance">
				Still have a question?
			</h2>
			<p class="mt-4 max-w-xl leading-7">
				Email us for help with your account or billing. Join the community to swap ideas and ask
				about using OpenPost.
			</p>
		</div>
		<div class="contact-actions">
			<a
				class="focus-ring contact-action"
				{...linkAttributes(discordCommunityUrl)}
				target="_blank"
				rel="noreferrer"
			>
				<span><MessageCircle aria-hidden="true" /></span>
				<span>
					<strong>Ask the Discord community</strong>
					<small>Ideas, tips, and general questions</small>
				</span>
				<ExternalLink aria-hidden="true" />
			</a>
			<a class="focus-ring contact-action" {...linkAttributes(supportMailUrl)}>
				<span><Mail aria-hidden="true" /></span>
				<span>
					<strong>Email {supportEmail}</strong>
					<small>Account, billing, privacy, and security questions</small>
				</span>
				<ArrowRight aria-hidden="true" />
			</a>
		</div>
	</div>
</section>

<style>
	.faq-body {
		padding-block: 1rem clamp(4rem, 8vw, 6rem);
		border-top: 1px solid var(--border);
	}

	.faq-layout {
		display: grid;
		gap: 2rem;
		padding-top: 2rem;
	}

	.faq-index {
		min-width: 0;
	}

	.faq-index p {
		font-size: 0.875rem;
		font-weight: 600;
	}

	.faq-index ul {
		display: flex;
		gap: 0.5rem;
		margin-top: 0.75rem;
		/* One scrollable chip row on narrow screens; the padding keeps focus rings inside the scroller. */
		overflow-x: auto;
		scrollbar-width: none;
		padding: 0.25rem;
		margin-inline: -0.25rem;
	}

	.faq-index ul::-webkit-scrollbar {
		display: none;
	}

	.faq-index li {
		flex: none;
	}

	.faq-index a {
		display: flex;
		min-height: 2.75rem;
		align-items: center;
		padding-inline: 1rem;
		border: 1px solid var(--border);
		border-radius: 999px;
		color: var(--muted-foreground);
		font-size: 0.875rem;
		font-weight: 550;
		white-space: nowrap;
	}

	.faq-index a:hover {
		color: var(--foreground);
	}

	@media (min-width: 64rem) {
		.faq-layout {
			grid-template-columns: 12rem minmax(0, 1fr);
			gap: clamp(3rem, 6vw, 6rem);
			padding-top: 3rem;
		}

		.faq-index {
			position: sticky;
			top: 6rem;
			align-self: start;
			padding-left: 1.25rem;
			border-left: 1px solid var(--border);
		}

		.faq-index ul {
			display: grid;
			gap: 0.1rem;
			overflow: visible;
			padding: 0;
			margin-inline: 0;
		}

		.faq-index a {
			padding-inline: 0;
			border: 0;
			border-radius: 0.5rem;
			font-size: 0.9375rem;
		}
	}

	.faq-main {
		display: grid;
		gap: 2rem;
		min-width: 0;
	}

	.faq-search {
		position: relative;
		display: grid;
		gap: 0.75rem;
	}

	.faq-search[hidden] {
		display: none;
	}

	.faq-search > :global(svg) {
		position: absolute;
		top: 0.95rem;
		left: 1rem;
		width: 1.125rem;
		height: 1.125rem;
		color: var(--muted-foreground);
		pointer-events: none;
	}

	.faq-search input {
		width: 100%;
		min-height: 3rem;
		padding: 0 1rem 0 2.75rem;
		border: 1px solid var(--border);
		border-radius: 0.75rem;
		background: var(--card);
		font-size: 1rem;
	}

	.search-status {
		font-size: 0.875rem;
		color: var(--muted-foreground);
	}

	.faq-group[hidden],
	.faq-list details[hidden] {
		display: none;
	}

	.no-match h3 {
		font-size: 1.375rem;
		font-weight: 600;
	}

	.no-match p {
		margin-top: 0.5rem;
		color: var(--muted-foreground);
	}

	.no-match button {
		min-height: 2.75rem;
		margin-top: 0.75rem;
		padding-inline: 1rem;
		border: 1px solid var(--border);
		border-radius: 0.5rem;
		font-weight: 550;
	}

	.topic-count {
		margin-left: auto;
		padding-left: 0.625rem;
		font-size: 0.8125rem;
		font-variant-numeric: tabular-nums;
		opacity: 0.7;
	}

	.faq-groups {
		display: grid;
		gap: clamp(3rem, 5vw, 4.5rem);
	}

	.faq-group {
		display: grid;
		gap: 1.5rem;
	}

	.faq-group-heading p {
		margin-top: 0.5rem;
		font-size: 1rem;
		color: var(--muted-foreground);
	}

	.faq-group-heading h3 {
		max-width: 28ch;
		font-size: clamp(1.55rem, 3vw, 2.25rem);
		font-weight: 620;
		line-height: 1.12;
		letter-spacing: -0.028em;
		text-wrap: balance;
	}

	.faq-list {
		border-block: 1px solid var(--border);
	}

	.faq-list details + details {
		border-top: 1px solid var(--border);
	}

	.faq-list summary {
		display: flex;
		min-height: 4rem;
		cursor: pointer;
		list-style: none;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		padding-block: 0.75rem;
		border-radius: 0.5rem;
		font-size: 1.0625rem;
		font-weight: 620;
		line-height: 1.45;
	}

	.summary-mark {
		color: var(--muted-foreground);
		font-size: 1.35rem;
		transition: transform 160ms cubic-bezier(0.16, 1, 0.3, 1);
	}

	details[open] .summary-mark {
		transform: rotate(45deg);
	}

	.faq-answer {
		max-width: 70ch;
		padding: 0 2rem 1.5rem 0;
	}

	.faq-answer p {
		font-size: 1.0625rem;
		line-height: 1.7;
		color: var(--muted-foreground);
	}

	.faq-answer a {
		display: inline-flex;
		min-height: 2.75rem;
		align-items: center;
		gap: 0.4rem;
		margin-top: 0.8rem;
		border-radius: 0.5rem;
		color: var(--primary);
		font-size: 0.9375rem;
		font-weight: 600;
	}

	.faq-answer a :global(svg) {
		width: 0.85rem;
		height: 0.85rem;
	}

	.contact-section {
		padding-block: 0 clamp(4rem, 8vw, 6rem);
	}

	.contact-card {
		--card-rule: color-mix(in oklch, var(--marketing-mint-ink) 20%, transparent);
		padding: clamp(24px, 4vw, 48px);
		border-radius: 16px;
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}

	.contact-actions {
		display: grid;
		border-block: 1px solid var(--card-rule);
	}

	.contact-action {
		display: grid;
		min-width: 0;
		min-height: 5.5rem;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: 1rem;
		padding: 1rem 0.25rem;
		border-radius: 0.5rem;
	}

	.contact-action + .contact-action {
		border-top: 1px solid var(--card-rule);
	}

	.contact-action > span:first-child {
		display: grid;
		width: 2.5rem;
		height: 2.5rem;
		place-items: center;
		border: 1px solid var(--card-rule);
		border-radius: 0.75rem;
		background: color-mix(in oklch, var(--marketing-mint-ink) 8%, transparent);
		color: inherit;
	}

	.contact-action > span:first-child :global(svg),
	.contact-action > :global(svg) {
		width: 1rem;
		height: 1rem;
	}

	.contact-action strong,
	.contact-action small {
		display: block;
	}

	.contact-action small {
		margin-top: 0.2rem;
		color: inherit;
		opacity: 0.85;
		font-size: 0.875rem;
		line-height: 1.45;
	}

	@media (prefers-reduced-motion: reduce) {
		.summary-mark {
			transition: none;
		}
	}
</style>
