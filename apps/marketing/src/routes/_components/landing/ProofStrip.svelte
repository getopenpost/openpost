<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import MessageCircle from '@lucide/svelte/icons/message-circle';
	import Newspaper from '@lucide/svelte/icons/newspaper';
	import { socialProofStrip } from '../../_social-proof';
	import GitHubStarPill from '../GitHubStarPill.svelte';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';
	import { reveal, STAGGER_MS } from '../motion/reveal';
</script>

<section class="proof marketing-shell" aria-labelledby="proof-title">
	<h2 id="proof-title" class="sr-only">What early users say</h2>
	<ul class="quotes" use:reveal>
		{#each socialProofStrip as item (item.sourceUrl + item.author)}
			<li>
				<figure>
					<blockquote cite={item.sourceUrl}>
						<p>“{item.excerpt ?? item.quote}”</p>
					</blockquote>
					<figcaption>
						<span class="mark" aria-hidden="true">
							{#if item.platform === 'discord' || item.platform === 'bluesky'}
								<PostizSocialLogo platform={item.platform} class="mark-logo" />
							{:else if item.platform === 'reddit'}
								<MessageCircle class="size-3.5" />
							{:else}
								<Newspaper class="size-3.5" />
							{/if}
						</span>
						<span class="who"><strong>{item.author}</strong>, {item.context}</span>
						<a class="focus-ring source" href={item.sourceUrl} target="_blank" rel="noreferrer"
							>{item.sourceLabel}<span class="sr-only">: quote by {item.author}</span>
							<ArrowUpRight class="size-3.5" aria-hidden="true" /></a
						>
					</figcaption>
				</figure>
			</li>
		{/each}
	</ul>
	<div class="more" use:reveal={{ kind: 'fade', delay: STAGGER_MS * 2 }}>
		<p>Open source under AGPL-3.0. Use Hosted, or run it on your own server for free.</p>
		<div class="actions">
			<GitHubStarPill label="Star on GitHub" class="proof-github" />
			<a href="#stories-title" class="focus-ring text-link"
				>Read what people say <ArrowDown size={16} aria-hidden="true" /></a
			>
		</div>
	</div>
</section>

<style>
	.proof {
		padding-block: clamp(40px, 5vw, 64px) 0;
	}
	.quotes {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.quotes li {
		min-width: 0;
		padding-inline: 28px;
		border-inline-start: 1px solid var(--border);
	}
	.quotes li:first-child {
		padding-inline-start: 0;
		border-inline-start: 0;
	}
	.quotes li:last-child {
		padding-inline-end: 0;
	}
	figure {
		display: flex;
		height: 100%;
		flex-direction: column;
		gap: 16px;
		margin: 0;
	}
	blockquote {
		margin: 0;
		color: var(--foreground);
		font-size: clamp(17px, 1.45vw, 20px);
		line-height: 1.45;
		letter-spacing: -0.015em;
		text-wrap: pretty;
	}
	figcaption {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: auto;
		color: var(--muted-foreground);
		font-size: 13px;
		line-height: 1.4;
	}
	.who {
		min-width: 0;
		flex: 1;
	}
	/* Positioned so its screen-reader label stays inside the phone scroller. */
	.source {
		position: relative;
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		gap: 4px;
		min-height: 44px;
		border-radius: 4px;
		padding-inline: 4px;
		color: var(--foreground);
		text-decoration: underline;
		text-underline-offset: 4px;
	}
	figcaption strong {
		color: var(--foreground);
		font-weight: 600;
		overflow-wrap: anywhere;
	}
	.mark {
		display: inline-grid;
		flex-shrink: 0;
		place-items: center;
		width: 26px;
		height: 26px;
		border-radius: 999px;
		background: color-mix(in oklab, currentColor 10%, transparent);
	}
	.mark :global(.mark-logo) {
		width: 14px;
		height: 14px;
	}
	.more {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 12px 24px;
		margin-top: 28px;
		border-top: 1px solid var(--border);
		padding-top: 16px;
	}
	.more p {
		margin: 0;
		color: var(--muted-foreground);
		font-size: 14px;
		line-height: 1.5;
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 20px;
	}
	.actions a {
		display: inline-flex;
		min-height: 44px;
		align-items: center;
		gap: 6px;
	}
	/* One row to swipe on small screens, so the proof costs one quote of height. */
	@media (max-width: 820px) {
		.quotes {
			display: flex;
			gap: 12px;
			margin-inline: calc(var(--marketing-gutter, 16px) * -1);
			padding-inline: var(--marketing-gutter, 16px);
			overflow-x: auto;
			scroll-snap-type: x mandatory;
			scroll-padding-inline: var(--marketing-gutter, 16px);
			scrollbar-width: none;
		}
		.quotes::-webkit-scrollbar {
			display: none;
		}
		.quotes li,
		.quotes li:first-child,
		.quotes li:last-child {
			flex: 0 0 min(82%, 360px);
			scroll-snap-align: start;
			border: 1px solid var(--border);
			border-radius: 14px;
			background: var(--card);
			padding: 18px;
		}
	}
</style>
