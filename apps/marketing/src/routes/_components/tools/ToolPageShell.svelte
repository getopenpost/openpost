<script lang="ts">
	import { ArrowLeft, ArrowRight } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import { captures } from '../../_captures';
	import ThemeImage from '../ThemeImage.svelte';
	import TrialButton from '../TrialButton.svelte';
	import {
		availableChannelCount,
		managedSignupUrl,
		managedTrialNote,
		tools,
		getToolCategory,
		type MarketingToolSlug
	} from '../../_marketing';
	import { previewTools } from '@openpost/social-images/marketing';
	import { toolArticles } from '../../tools/_articles';
	let { slug, children }: { slug: MarketingToolSlug; children: Snippet } = $props();
	const isPreview = $derived(
		slug === 'post-preview-generator' || previewTools.some((tool) => tool.slug === slug)
	);
	const hasDraftAction = $derived(
		['multi-platform-character-counter', 'thread-splitter', 'linkedin-text-formatter'].includes(
			slug
		)
	);
	const fullWidth = $derived(isPreview || hasDraftAction);
	const article = $derived(toolArticles[slug]);
	const related = $derived(
		tools
			.filter((tool) => tool.slug !== slug)
			.toSorted(
				(left, right) =>
					Number(getToolCategory(right.slug) === getToolCategory(slug)) -
					Number(getToolCategory(left.slug) === getToolCategory(slug))
			)
			.slice(0, 4)
	);
</script>

<section class="tool-page marketing-shell">
	<a href="/tools" class="back-link focus-ring"><ArrowLeft size={16} /> All free tools</a>
	<div class="tool-layout" class:preview-layout={fullWidth}>
		<div class="tool-main">
			<header>
				<h1 class="marketing-title marketing-title--compact">{article.title}</h1>
				<p>{article.description}</p>
			</header>
			<div class="tool-controls" data-agent-exclude="interactive-tool">
				<noscript><p class="no-script">Turn on JavaScript to use this tool.</p></noscript>
				{@render children()}
			</div>
			<p class="privacy-note">{article.privacy}</p>
			<article class="tool-guide" data-agent-include="tool-explanation">
				<section>
					<h2>How to use it</h2>
					<ol>
						{#each article.steps as step (step)}<li>{step}</li>{/each}
					</ol>
				</section>
				{#each article.sections as section (section.title)}
					<section>
						<h2>{section.title}</h2>
						{#each section.paragraphs as paragraph (paragraph)}
							<p>
								{paragraph}
							</p>
						{/each}
					</section>
				{/each}
				<section>
					<h2>Common questions</h2>
					<div class="faq-list">
						{#each article.questions as item (item.question)}
							<details>
								<summary class="focus-ring">{item.question}</summary>
								<p>{item.answer}</p>
							</details>
						{/each}
					</div>
				</section>
				<section>
					<h2>Related tools</h2>
					<div class="related-tools">
						{#each related as tool (tool.slug)}
							<a class="focus-ring" href={`/tools/${tool.slug}`}>
								{tool.name}<ArrowRight size={16} />
							</a>
						{/each}
					</div>
				</section>
			</article>
		</div>
		{#if !fullWidth}
			<aside
				class="tool-promo"
				aria-label="Create and schedule with OpenPost"
				data-agent-exclude="application-cta"
			>
				<div class="promo-content">
					<h2>Need to post it somewhere?</h2>
					<p>
						OpenPost queues posts for {availableChannelCount} networks, with no fees per network.
					</p>
					<TrialButton href={managedSignupUrl}>Start free trial</TrialButton>
					<small>{managedTrialNote}</small>
				</div>
				<ThemeImage
					class="promo-preview"
					lightSrc={captures.calendar.light}
					darkSrc={captures.calendar.dark}
					alt="Scheduled posts in the OpenPost calendar"
					width={2880}
					height={1920}
					loading="lazy"
				/>
			</aside>
		{/if}
	</div>
</section>

<style>
	.tool-page {
		padding-block: 28px 72px;
	}
	.back-link {
		display: inline-flex;
		align-items: center;
		gap: 8px;
		min-height: 44px;
		font-size: 13px;
		color: var(--muted-foreground);
		border-radius: 4px;
	}
	.tool-layout {
		display: grid;
		gap: 48px;
		align-items: start;
		margin-top: 24px;
	}
	.tool-main {
		min-width: 0;
		container: tool / inline-size;
	}
	header {
		padding-block: 16px 28px;
	}
	header > p {
		margin-top: 18px;
		font-size: 17px;
		line-height: 1.7;
		color: var(--muted-foreground);
	}
	.tool-controls :global(> div) {
		margin-top: 0;
	}
	.tool-controls {
		min-width: 0;
	}
	.privacy-note {
		font-size: 14px;
		line-height: 1.7;
		color: var(--muted-foreground);
		margin-top: 16px;
	}
	.no-script {
		padding: 16px;
		border: 1px solid var(--border);
		border-radius: 8px;
		margin-bottom: 20px;
		font-size: 14px;
	}
	.tool-guide {
		max-width: 72ch;
		margin-top: 56px;
	}
	.tool-guide section + section {
		margin-top: 48px;
	}
	.tool-guide h2 {
		font-size: 27px;
		line-height: 1.25;
		letter-spacing: -0.025em;
		font-weight: 550;
		margin-bottom: 20px;
		text-wrap: balance;
	}
	.tool-guide p,
	.tool-guide li {
		color: var(--muted-foreground);
		font-size: 16px;
		line-height: 1.8;
	}
	.tool-guide p + p {
		margin-top: 18px;
	}
	.tool-guide ol {
		list-style: decimal;
		padding-inline-start: 24px;
	}
	.tool-guide li + li {
		margin-top: 10px;
	}
	.tool-promo {
		min-width: 0;
		border-radius: 16px;
		overflow: hidden;
		background: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.promo-content {
		position: relative;
		z-index: 0;
		padding: 28px;
	}
	.tool-promo h2 {
		font-size: 32px;
		line-height: 1.16;
		font-weight: 550;
		letter-spacing: -0.03em;
	}
	.tool-promo p {
		margin-block: 20px;
		font-size: 16px;
		line-height: 1.6;
	}
	.tool-promo small {
		display: block;
		margin-top: 12px;
		font-size: 13px;
		line-height: 1.6;
	}
	.tool-promo :global(.promo-preview) {
		display: block;
		width: calc(100% - 28px);
		height: auto;
		margin-inline-start: 28px;
		border-start-start-radius: 10px;
	}
	.related-tools {
		display: grid;
	}
	.related-tools a {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 16px;
		min-height: 52px;
		padding-block: 12px;
		border-bottom: 1px solid var(--border);
		border-radius: 4px;
		font-size: 15px;
	}
	@media (min-width: 1100px) {
		.tool-layout:not(.preview-layout) {
			grid-template-columns: minmax(0, 1fr) 300px;
		}
		.tool-promo {
			position: sticky;
			top: 104px;
		}
	}
	@container tool (max-width: 920px) {
		.tool-controls :global([class*='lg:grid-cols-[']),
		.tool-controls :global([class*='xl:grid-cols-[']) {
			grid-template-columns: minmax(0, 1fr);
		}
	}
</style>
