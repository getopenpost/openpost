<script lang="ts">
	import { ditherSurface } from '@openpost/dither';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import type { SocialProofQuote } from '../../_social-proof';
	import PostizSocialLogo from '../PostizSocialLogo.svelte';

	let { item }: { item: SocialProofQuote } = $props();

	const source = $derived(
		{
			reddit: { where: item.context, action: 'View on Reddit' },
			bluesky: { where: item.context, action: 'View on Bluesky' },
			discord: { where: 'Discord', action: 'Join the Discord' },
			blog: { where: item.context, action: 'Read the post' }
		}[item.platform]
	);

	const initial = $derived(item.author.replace(/^u\//, '').charAt(0).toUpperCase());
</script>

<!-- One card for every source: the words, then who said them and a mark that links to where. -->
{#if item.platform === 'blog'}
	<figure class="post blog" data-dither-panel use:ditherSurface>
		<blockquote cite={item.sourceUrl}><p>{item.quote}</p></blockquote>
		<figcaption>{@render person()}</figcaption>
	</figure>
{:else}
	<figure class={['post', item.platform]}>
		<blockquote cite={item.sourceUrl}><p>{item.quote}</p></blockquote>
		<figcaption>{@render person()}</figcaption>
	</figure>
{/if}

{#snippet person()}
	{#if item.avatar}
		<img class="avatar" src={item.avatar} alt="" width="40" height="40" loading="lazy" />
	{:else}
		<span class="avatar" aria-hidden="true">{initial}</span>
	{/if}
	<span class="who">
		<strong>{item.author}</strong>
		<span class="meta">{source.where}</span>
	</span>
	<a
		class="focus-ring source"
		href={item.sourceUrl}
		target="_blank"
		rel="noreferrer"
		aria-label={`${source.action}: quote by ${item.author}`}
		title={source.action}
	>
		{#if item.platform === 'reddit'}
			<svg class="reddit-mark" viewBox="0 0 24 24" aria-hidden="true"
				><path
					fill="currentColor"
					d="M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286A.72.72 0 0 0 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0m4.388 3.199a1.999 1.999 0 1 1-1.947 2.46v.002a2.37 2.37 0 0 0-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363a2.802 2.802 0 1 1 2.908 4.753c-.088 3.256-3.637 5.876-7.997 5.876c-4.361 0-7.905-2.617-7.998-5.87a2.8 2.8 0 0 1 1.189-5.34c.645 0 1.239.218 1.712.585c1.275-.79 2.881-1.291 4.64-1.365v-.01a3.23 3.23 0 0 1 2.88-3.207a2 2 0 0 1 1.959-1.595m-8.085 8.376c-.784 0-1.459.78-1.506 1.797s.64 1.429 1.426 1.429s1.371-.369 1.418-1.385s-.553-1.841-1.338-1.841m7.406 0c-.786 0-1.385.824-1.338 1.841s.634 1.385 1.418 1.385c.785 0 1.473-.413 1.426-1.429c-.046-1.017-.721-1.797-1.506-1.797m-3.703 4.013c-.974 0-1.907.048-2.77.135a.222.222 0 0 0-.183.305a3.2 3.2 0 0 0 2.953 1.964a3.2 3.2 0 0 0 2.953-1.964a.222.222 0 0 0-.184-.305a28 28 0 0 0-2.769-.135"
				/></svg
			>
		{:else if item.platform === 'blog'}
			<ArrowUpRight size={18} aria-hidden="true" />
		{:else}
			<PostizSocialLogo platform={item.platform} class="mark-logo" />
		{/if}
	</a>
{/snippet}

<style>
	.post {
		position: relative;
		display: flex;
		flex-direction: column;
		gap: 20px;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: 14px;
		background: var(--card);
		padding: 22px 22px 14px;
		color: var(--foreground);
	}
	.post > :global(*) {
		position: relative;
	}
	blockquote {
		font-size: 17px;
		line-height: 1.55;
		letter-spacing: -0.01em;
		text-wrap: pretty;
		overflow-wrap: anywhere;
	}
	figcaption {
		display: flex;
		align-items: center;
		gap: 12px;
		min-width: 0;
		font-size: 14px;
		line-height: 1.35;
	}
	.avatar {
		display: inline-grid;
		flex-shrink: 0;
		place-items: center;
		width: 40px;
		height: 40px;
		border-radius: 999px;
		background: color-mix(in oklab, currentColor 8%, transparent);
		object-fit: cover;
		font-size: 15px;
		font-weight: 600;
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
	.source {
		display: inline-grid;
		flex-shrink: 0;
		place-items: center;
		width: 44px;
		height: 44px;
		margin-right: -10px;
		border-radius: 10px;
		transition: background-color var(--theme-duration-normal, 160ms) var(--marketing-ease-out);
	}
	.source :global(.mark-logo) {
		width: 20px;
		height: 20px;
	}
	.reddit-mark {
		width: 22px;
		height: 22px;
		color: #ff4500;
	}
	@media (hover: hover) and (pointer: fine) {
		.source:hover {
			background-color: color-mix(in oklab, currentColor 8%, transparent);
		}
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
	.blog blockquote {
		font-size: 20px;
		font-weight: 500;
		line-height: 1.45;
		letter-spacing: -0.02em;
	}
	@media (max-width: 680px) {
		.post {
			padding: 18px 18px 10px;
		}
		.blog blockquote {
			font-size: 18px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.source {
			transition: none;
		}
	}
</style>
