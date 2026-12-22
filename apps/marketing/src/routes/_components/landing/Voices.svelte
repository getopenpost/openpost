<script lang="ts">
	import { socialProofQuotes } from '../../_social-proof';
	import { reveal } from '../motion/reveal';
	import QuotePost from './QuotePost.svelte';

	// The list is ordered for reading. The most specific quotes come first.
	const quotes = socialProofQuotes.slice(0, 7).filter((item) => item.quote.length > 30);
</script>

<section class="voices marketing-shell" aria-labelledby="voices-title">
	<h2 id="voices-title" class="landing-title" use:reveal>Heard from people using OpenPost</h2>
	<div class="wall" use:reveal>
		{#each quotes as item (item.sourceUrl + item.author)}
			<QuotePost {item} />
		{/each}
	</div>
</section>

<style>
	h2 {
		margin-bottom: clamp(2rem, 4vw, 3.25rem);
		text-align: center;
	}
	.wall {
		columns: 20rem 3;
		column-gap: clamp(0.875rem, 1.6vw, 1.25rem);
	}
	.wall :global(.post) {
		margin-bottom: clamp(0.875rem, 1.6vw, 1.25rem);
		break-inside: avoid;
	}
</style>
