<script lang="ts">
	import Pause from '@lucide/svelte/icons/pause';
	import Play from '@lucide/svelte/icons/play';
	import { socialProofQuotes } from '../../_social-proof';
	import { live } from '../motion/live';
	import QuotePost from './QuotePost.svelte';

	// Long quotes share one lane and short ones the other, and a longer quote gets a wider card,
	// so every card in a lane fills about the same height.
	const LONG = 100;
	const rows = [
		socialProofQuotes.filter((item) => item.quote.length > LONG),
		socialProofQuotes.filter((item) => item.quote.length <= LONG)
	];
	const cardWidth = (quote: string) => Math.round(17 + Math.min(quote.length, 240) / 18);
	let paused = $state(false);
</script>

<section class="voices" class:paused aria-labelledby="voices-title" use:live>
	<div class="marketing-shell head">
		<h2 id="voices-title">What people say.</h2>
		<button
			type="button"
			class="focus-ring"
			aria-pressed={paused}
			aria-label="Pause moving quotes"
			onclick={() => (paused = !paused)}
		>
			{#if paused}<Play size={18} aria-hidden="true" />{:else}<Pause
					size={18}
					aria-hidden="true"
				/>{/if}
		</button>
	</div>
	{#each rows as row, index (index)}
		<div class="lane" class:back={index === 1}>
			<div class="belt">
				{#each [0, 1, 2] as copy (copy)}
					<div class="run" aria-hidden={copy > 0 || undefined} inert={copy > 0}>
						{#each row as item (item.sourceUrl + item.author)}
							<div class="cell" style:--card="{cardWidth(item.quote)}rem"><QuotePost {item} /></div>
						{/each}
					</div>
				{/each}
			</div>
		</div>
	{/each}
</section>

<style>
	.voices {
		overflow: clip;
		padding-block: clamp(4.5rem, 8vw, 7rem);
	}
	.head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
		margin-bottom: clamp(1.5rem, 3vw, 2.5rem);
	}
	h2 {
		font-size: clamp(2.25rem, 4.6vw, 4.25rem);
		font-weight: 600;
		line-height: 1;
		letter-spacing: -0.04em;
	}
	button {
		display: grid;
		place-items: center;
		width: 2.75rem;
		height: 2.75rem;
		flex: none;
		border: 1px solid var(--border);
		border-radius: 999px;
		cursor: pointer;
	}
	.lane + .lane {
		margin-top: 1rem;
	}
	.belt {
		display: flex;
		width: max-content;
		animation: drift 70s linear infinite paused;
	}
	.back .belt {
		animation-direction: reverse;
		animation-duration: 84s;
	}
	.voices:global([data-live]) .belt {
		animation-play-state: running;
	}
	.voices.paused .belt,
	.lane:hover .belt,
	.lane:focus-within .belt {
		animation-play-state: paused !important;
	}
	@keyframes drift {
		to {
			transform: translateX(calc(-100% / 3));
		}
	}
	.run {
		display: flex;
		align-items: stretch;
		gap: 1rem;
		padding-inline-end: 1rem;
	}
	.cell {
		display: grid;
		width: min(max(var(--card), 14vw), 84vw);
	}
	.cell :global(figcaption) {
		margin-top: auto;
	}
	@media (prefers-reduced-motion: reduce) {
		button,
		.run[aria-hidden] {
			display: none;
		}
		.lane {
			overflow-x: auto;
		}
		.belt {
			animation: none;
		}
	}
</style>
