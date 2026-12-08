<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import MessageCircle from '@lucide/svelte/icons/message-circle';
	import Newspaper from '@lucide/svelte/icons/newspaper';
	import { socialProofWall, type SocialProofQuote } from '../_social-proof';
	import Community from './Community.svelte';
	import PostizSocialLogo from './PostizSocialLogo.svelte';
	import { reveal, STAGGER_MS } from './motion/reveal';

	// Tinted cards first so they fill the top row; the grid gives each row one height,
	// so the three columns end level. The strip under the hero holds the other quotes.
	const ordered = [...socialProofWall].sort((a, b) => Number(!a.tone) - Number(!b.tone));
</script>

<section class="stories section-pad" aria-labelledby="stories-title">
	<div class="marketing-shell">
		<div class="intro" use:reveal>
			<h2 id="stories-title" class="section-heading">What people say.</h2>
			<p>
				Quotes from Reddit, Bluesky, a self-hosting blog and our Discord, linked to where they were
				said.
			</p>
		</div>
		<div class="wall">
			{#each ordered as item, index (item.sourceUrl + item.author)}
				<div class="cell" use:reveal={{ delay: (index % 3) * STAGGER_MS }}>
					{#if item.tone}
						<figure data-dither-panel use:ditherSurface class={['card', 'toned', item.tone]}>
							<blockquote cite={item.sourceUrl}>
								<p>“{item.quote}”</p>
							</blockquote>
							<figcaption>{@render caption(item)}</figcaption>
						</figure>
					{:else}
						<figure class="card">
							<blockquote cite={item.sourceUrl}>
								<p>“{item.quote}”</p>
							</blockquote>
							<figcaption>{@render caption(item)}</figcaption>
						</figure>
					{/if}
				</div>
			{/each}
		</div>
		<Community />
	</div>
</section>

{#snippet caption(item: SocialProofQuote)}
	<span class="mark" aria-hidden="true">
		{#if item.platform === 'discord' || item.platform === 'bluesky'}
			<PostizSocialLogo platform={item.platform} class="mark-logo" />
		{:else if item.platform === 'reddit'}
			<MessageCircle class="size-4" />
		{:else}
			<Newspaper class="size-4" />
		{/if}
	</span>
	<span class="who">
		<strong>{item.author}</strong>
		<span class="where">{item.context}</span>
	</span>
	<a class="focus-ring source" href={item.sourceUrl} target="_blank" rel="noreferrer"
		>{item.sourceLabel}<span class="sr-only">: quote by {item.author}</span>
		<ArrowUpRight class="size-3.5" aria-hidden="true" /></a
	>
{/snippet}

<style>
	.stories {
		border-block: 1px solid var(--border);
	}
	.intro p {
		max-width: 52ch;
		margin-top: 12px;
		color: var(--muted-foreground);
		font-size: 16px;
		line-height: 1.6;
	}
	.wall {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 20px;
		margin-top: 40px;
	}
	.cell {
		display: flex;
		min-width: 0;
	}
	.card {
		width: 100%;
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 20px;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 14px;
		background: var(--card);
		padding: 24px;
		color: var(--foreground);
	}
	.card blockquote {
		font-size: 17px;
		line-height: 1.55;
		letter-spacing: -0.01em;
		text-wrap: pretty;
	}
	.toned {
		border-color: transparent;
	}
	.mint {
		background-color: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.blue {
		background-color: var(--marketing-blue);
		color: var(--marketing-blue-ink);
	}
	.lilac {
		background-color: var(--marketing-lilac);
		color: var(--marketing-lilac-ink);
	}
	.card > :global(*) {
		position: relative;
	}
	figcaption {
		display: flex;
		align-items: center;
		gap: 10px;
		margin-top: auto;
		font-size: 13px;
		line-height: 1.4;
	}
	.mark {
		display: inline-grid;
		flex-shrink: 0;
		place-items: center;
		width: 32px;
		height: 32px;
		border-radius: 999px;
		background: color-mix(in oklab, currentColor 8%, transparent);
	}
	.mark :global(.mark-logo) {
		width: 16px;
		height: 16px;
	}
	.who {
		display: flex;
		min-width: 0;
		flex: 1;
		flex-direction: column;
	}
	.who strong {
		overflow-wrap: anywhere;
		font-weight: 600;
	}
	.where {
		opacity: 0.75;
	}
	.source {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		gap: 4px;
		min-height: 44px;
		border-radius: 4px;
		padding-inline: 4px;
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	@media (max-width: 1080px) {
		.wall {
			grid-template-columns: minmax(0, 1fr);
			gap: 16px;
		}
	}
	@media (max-width: 680px) {
		.card {
			padding: 20px;
		}
	}
</style>
