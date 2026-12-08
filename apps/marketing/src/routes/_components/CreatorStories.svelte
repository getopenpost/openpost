<script lang="ts">
	import { socialProofQuotes } from '../_social-proof';
	import QuotePost from './landing/QuotePost.svelte';
	import { reveal, STAGGER_MS } from './motion/reveal';

	/** Phones show this many quotes; the rest open behind "Show more". */
	const mobileVisible = 5;
</script>

<section class="stories section-pad" aria-labelledby="stories-title">
	<div class="marketing-shell">
		<div class="section-head" use:reveal>
			<h2 id="stories-title" class="section-heading">What people say.</h2>
			<p class="section-lead">
				Comments from Reddit, Bluesky, a self-hosting blog and our Discord, quoted word for word and
				linked to where they were said.
			</p>
		</div>
		<!-- On phones the last quotes hide; the <details> below reveals them through :has(), no JavaScript. -->
		<div class="wall">
			{#each socialProofQuotes as item, index (item.sourceUrl + item.author)}
				<div
					class={['cell', index >= mobileVisible && 'extra']}
					use:reveal={{ delay: (index % 3) * STAGGER_MS }}
				>
					<QuotePost {item} />
				</div>
			{/each}
		</div>
		<details class="more">
			<summary class="focus-ring">
				<span class="closed-label">Show {socialProofQuotes.length - mobileVisible} more quotes</span
				>
				<span class="open-label">Show fewer quotes</span>
			</summary>
		</details>
	</div>
</section>

<style>
	.stories {
		border-block: 1px solid var(--border);
	}
	/* Columns let short and long posts stack without gaps between rows. */
	.wall {
		columns: 3;
		column-gap: 24px;
	}
	.cell {
		break-inside: avoid;
		margin-bottom: 24px;
	}
	.more {
		display: none;
	}
	@media (max-width: 1080px) {
		.wall {
			columns: 2;
		}
	}
	@media (max-width: 680px) {
		.wall {
			columns: 1;
		}
		.cell {
			margin-bottom: 16px;
		}
		.extra {
			display: none;
		}
		.stories:has(.more[open]) .extra {
			display: block;
		}
		.more {
			display: block;
		}
		.open-label,
		.more[open] .closed-label {
			display: none;
		}
		.more[open] .open-label {
			display: inline;
		}
		.more summary {
			display: flex;
			align-items: center;
			justify-content: center;
			min-height: 48px;
			border: 1px solid var(--border);
			border-radius: 9px;
			background: var(--card);
			font-size: 15px;
			font-weight: 550;
			cursor: pointer;
			list-style: none;
		}
		.more summary::-webkit-details-marker {
			display: none;
		}
	}
</style>
