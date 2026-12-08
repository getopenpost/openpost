<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Newspaper from '@lucide/svelte/icons/newspaper';
	import type { SocialProofQuote } from '../../_social-proof';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';

	let { item }: { item: SocialProofQuote } = $props();

	const sourceAction = {
		reddit: 'View on Reddit',
		bluesky: 'View on Bluesky',
		discord: 'Join the Discord',
		blog: 'Read the post'
	} as const;

	const initial = $derived(item.author.replace(/^u\//, '').charAt(0).toUpperCase());
</script>

<!-- Each quote is drawn like the post it came from, in our own styling. Only the data
     is shown: no avatars, counts or timestamps the source does not give us. -->
{#if item.platform === 'blog'}
	<figure data-dither-panel use:ditherSurface class="post blog">
		<header class="head">
			<span class="mark blog-mark" aria-hidden="true"><Newspaper size={16} /></span>
			<span class="who">
				<strong>{item.context}</strong>
				<span class="meta">Blog post</span>
			</span>
		</header>
		<blockquote cite={item.sourceUrl}>
			<p>“{item.quote}”</p>
		</blockquote>
		<figcaption>{@render footer(`${item.author}, ${item.context}`)}</figcaption>
	</figure>
{:else}
	<figure class={['post', item.platform]}>
		<header class="head">
			{#if item.platform === 'reddit'}
				<span class="mark reddit-mark" aria-hidden="true">
					<svg viewBox="0 0 24 24" width="18" height="18"
						><path
							fill="currentColor"
							d="M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286A.72.72 0 0 0 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0m4.388 3.199a1.999 1.999 0 1 1-1.947 2.46v.002a2.37 2.37 0 0 0-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363a2.802 2.802 0 1 1 2.908 4.753c-.088 3.256-3.637 5.876-7.997 5.876c-4.361 0-7.905-2.617-7.998-5.87a2.8 2.8 0 0 1 1.189-5.34c.645 0 1.239.218 1.712.585c1.275-.79 2.881-1.291 4.64-1.365v-.01a3.23 3.23 0 0 1 2.88-3.207a2 2 0 0 1 1.959-1.595m-8.085 8.376c-.784 0-1.459.78-1.506 1.797s.64 1.429 1.426 1.429s1.371-.369 1.418-1.385s-.553-1.841-1.338-1.841m7.406 0c-.786 0-1.385.824-1.338 1.841s.634 1.385 1.418 1.385c.785 0 1.473-.413 1.426-1.429c-.046-1.017-.721-1.797-1.506-1.797m-3.703 4.013c-.974 0-1.907.048-2.77.135a.222.222 0 0 0-.183.305a3.2 3.2 0 0 0 2.953 1.964a3.2 3.2 0 0 0 2.953-1.964a.222.222 0 0 0-.184-.305a28 28 0 0 0-2.769-.135"
						/></svg
					>
				</span>
				<span class="who">
					<strong>{item.context}</strong>
					<span class="meta">Comment by {item.author}</span>
				</span>
			{:else if item.platform === 'discord'}
				<span class="mark" aria-hidden="true">
					<PostizSocialLogo platform="discord" class="mark-logo" />
				</span>
				<span class="who">
					<strong>OpenPost Discord</strong>
					<span class="meta">Community server</span>
				</span>
			{:else}
				<span class="avatar" aria-hidden="true">{initial}</span>
				<span class="who">
					<strong>{item.author}</strong>
					<span class="meta">{item.context}</span>
				</span>
				<span class="network" aria-hidden="true">
					<PostizSocialLogo platform="bluesky" class="mark-logo" />
				</span>
			{/if}
		</header>

		{#if item.platform === 'discord'}
			<div class="message">
				<span class="avatar" aria-hidden="true">{initial}</span>
				<div class="message-body">
					<strong class="username">{item.author}</strong>
					<blockquote cite={item.sourceUrl}><p>{item.quote}</p></blockquote>
				</div>
			</div>
		{:else}
			<blockquote cite={item.sourceUrl}><p>{item.quote}</p></blockquote>
		{/if}

		<figcaption>
			{@render footer(
				item.platform === 'reddit'
					? `${item.author} in ${item.context}`
					: item.platform === 'discord'
						? `${item.author} in the OpenPost Discord`
						: `${item.author} (${item.context}) on Bluesky`
			)}
		</figcaption>
	</figure>
{/if}

{#snippet footer(attribution: string)}
	<span class="sr-only">{attribution}</span>
	<a class="focus-ring source" href={item.sourceUrl} target="_blank" rel="noreferrer"
		>{sourceAction[item.platform]}<span class="sr-only">: quote by {item.author}</span>
		<ArrowUpRight size={15} aria-hidden="true" /></a
	>
{/snippet}

<style>
	.post {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 16px;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 14px;
		background: var(--card);
		padding: 20px 22px 12px;
		color: var(--foreground);
	}
	.post > :global(*) {
		position: relative;
	}
	.head {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
		font-size: 14px;
		line-height: 1.35;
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
	.meta {
		overflow-wrap: anywhere;
		color: var(--muted-foreground);
		font-size: 13px;
	}
	.mark,
	.avatar {
		display: inline-grid;
		flex-shrink: 0;
		place-items: center;
		width: 34px;
		height: 34px;
		border-radius: 999px;
		background: color-mix(in oklab, var(--foreground) 7%, transparent);
	}
	.avatar {
		font-size: 14px;
		font-weight: 600;
		color: var(--foreground);
	}
	.mark :global(.mark-logo),
	.network :global(.mark-logo) {
		width: 18px;
		height: 18px;
	}
	.network {
		display: inline-grid;
		flex-shrink: 0;
		align-self: flex-start;
	}
	.reddit-mark {
		background: transparent;
		color: #ff4500;
	}
	.reddit-mark svg {
		width: 30px;
		height: 30px;
	}
	blockquote {
		font-size: 17px;
		line-height: 1.55;
		letter-spacing: -0.01em;
		text-wrap: pretty;
		overflow-wrap: anywhere;
	}
	/* A Reddit comment hangs off its thread line. */
	.reddit blockquote {
		margin-left: 16px;
		border-left: 2px solid var(--border);
		padding-left: 16px;
	}
	/* A Discord message sits in the channel: avatar, name, then the text. */
	.message {
		display: flex;
		gap: 12px;
		border-radius: 10px;
		background: color-mix(in oklab, var(--foreground) 4%, transparent);
		padding: 12px 14px;
	}
	.message-body {
		display: grid;
		min-width: 0;
		gap: 2px;
	}
	.username {
		font-size: 14px;
		font-weight: 600;
	}
	.message blockquote {
		font-size: 16px;
	}
	.bluesky blockquote {
		font-size: 18px;
	}
	.blog {
		border-color: transparent;
		background-color: var(--marketing-mint);
		color: var(--marketing-mint-ink);
	}
	.blog .meta {
		color: inherit;
		opacity: 0.8;
	}
	.blog-mark {
		background: color-mix(in oklab, currentColor 10%, transparent);
	}
	.blog blockquote {
		font-size: 20px;
		font-weight: 500;
		line-height: 1.45;
		letter-spacing: -0.02em;
	}
	figcaption {
		display: flex;
		justify-content: flex-end;
		margin-inline: -4px;
	}
	.source {
		display: inline-flex;
		align-items: center;
		gap: 4px;
		min-height: 44px;
		border-radius: 4px;
		padding-inline: 4px;
		font-size: 14px;
		font-weight: 550;
		text-decoration: underline;
		text-decoration-color: color-mix(in oklab, currentColor 35%, transparent);
		text-underline-offset: 4px;
	}
	.source:hover {
		text-decoration-color: currentColor;
	}
	@media (max-width: 680px) {
		.post {
			padding: 18px 18px 10px;
		}
		.blog blockquote {
			font-size: 18px;
		}
	}
</style>
