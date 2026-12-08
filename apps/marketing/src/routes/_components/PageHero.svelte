<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		/** Centered for brand pages, start-aligned for catalogue and reference pages. */
		align?: 'center' | 'start';
		title: Snippet;
		/** Id for the H1, for sections labelled by the page title. */
		titleId?: string;
		lead?: Snippet | string;
		actions?: Snippet;
		/** Side panel beside a start-aligned hero, stacked under it on narrow screens. */
		aside?: Snippet;
	}
	let { align = 'center', title, titleId, lead, actions, aside }: Props = $props();
</script>

<!-- The title and lead keep their opacity while they enter: text that starts invisible is
     never counted as the page's largest paint, which then waits for the cookie notice. -->
<header class="page-hero" data-align={align} class:has-aside={aside}>
	<div class="page-hero-main">
		<h1
			id={titleId}
			class="marketing-title marketing-title--compact enter enter-solid"
			style="--enter-index: 0"
		>
			{@render title()}
		</h1>
		{#if typeof lead === 'string'}
			<p class="page-hero-lead marketing-copy enter enter-solid" style="--enter-index: 1">{lead}</p>
		{:else if lead}
			<div class="page-hero-lead marketing-copy enter enter-solid" style="--enter-index: 1">
				{@render lead()}
			</div>
		{/if}
		{#if actions}
			<div class="page-hero-actions enter" style="--enter-index: 2">{@render actions()}</div>
		{/if}
	</div>
	{#if aside}
		<div class="page-hero-aside enter" style="--enter-index: 3">{@render aside()}</div>
	{/if}
</header>

<style>
	.page-hero {
		padding-block: clamp(3rem, 5vw, 4.5rem) clamp(2rem, 3.5vw, 3rem);
	}
	h1 {
		max-width: 20ch;
	}
	.page-hero-lead {
		max-width: 60ch;
		margin-top: 1.5rem;
	}
	.page-hero-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 1rem 1.5rem;
		margin-top: 2rem;
	}
	[data-align='center'] .page-hero-main {
		text-align: center;
	}
	[data-align='center'] h1,
	[data-align='center'] .page-hero-lead {
		margin-inline: auto;
	}
	[data-align='center'] .page-hero-actions {
		justify-content: center;
	}
	.has-aside {
		display: grid;
		gap: 2.25rem;
	}
	@media (min-width: 900px) {
		.has-aside {
			grid-template-columns: minmax(0, 1.4fr) minmax(0, 0.7fr);
			align-items: start;
			gap: 4.5rem;
		}
	}
</style>
