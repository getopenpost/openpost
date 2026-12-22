<script lang="ts">
	import { socialProofQuotes } from '../../_social-proof';
	import { reveal, STAGGER_MS } from '../motion/reveal';
	import QuotePost from './QuotePost.svelte';

	/** Phones show this many quotes. The rest open behind a button that works without scripts. */
	const FIRST = 5;
	const rest = socialProofQuotes.length - FIRST;
</script>

<section class="voices marketing-shell" aria-labelledby="voices-title">
	<h2 id="voices-title" class="landing-title" use:reveal>From people who had other things to do</h2>
	<div class="wall">
		{#each socialProofQuotes as item, index (item.sourceUrl + item.author)}
			<div
				class="cell"
				class:extra={index >= FIRST}
				use:reveal={{ delay: (index % 3) * STAGGER_MS }}
			>
				<QuotePost {item} />
			</div>
		{/each}
	</div>
	{#if rest > 0}
		<details class="more">
			<summary class="focus-ring">
				<span class="closed">Show {rest} more quotes</span>
				<span class="opened">Show fewer quotes</span>
			</summary>
		</details>
	{/if}
</section>

<style>
	h2 {
		margin-bottom: clamp(1.75rem, 3.4vw, 3rem);
		text-align: center;
	}
	/* Columns let short and long quotes stack without gaps between rows. */
	.wall {
		columns: 3;
		column-gap: 1.25rem;
	}
	.cell {
		break-inside: avoid;
		padding-bottom: 1.25rem;
	}
	.more {
		display: none;
	}
	@media (max-width: 63.99rem) {
		.wall {
			columns: 2;
		}
	}
	@media (max-width: 43.99rem) {
		.wall {
			columns: 1;
		}
		.cell {
			padding-bottom: 0.875rem;
		}
		.extra {
			display: none;
		}
		.voices:has(.more[open]) .extra {
			display: block;
		}
		.more {
			display: block;
		}
		.opened,
		.more[open] .closed {
			display: none;
		}
		.more[open] .opened {
			display: inline;
		}
		summary {
			display: grid;
			place-items: center;
			min-height: 3rem;
			border: 1px solid var(--border);
			border-radius: 0.625rem;
			background: var(--card);
			font-weight: 550;
			cursor: pointer;
			list-style: none;
		}
		summary::-webkit-details-marker {
			display: none;
		}
	}
</style>
