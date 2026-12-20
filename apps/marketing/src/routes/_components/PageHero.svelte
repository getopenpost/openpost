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
		/** Small row under the lead (review date, reading time, counts). */
		meta?: Snippet;
		/** Side panel beside a start-aligned hero, stacked under it on narrow screens. */
		aside?: Snippet;
	}
	let { align = 'center', title, titleId, lead, actions, meta, aside }: Props = $props();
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
		{#if meta}
			<div class="page-hero-meta enter" style="--enter-index: 2">{@render meta()}</div>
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
	/* One rhythm for every inner page: 56px above and 40px below at 390, 88px and 56px at 1440. */
	.page-hero {
		padding-block: clamp(3.5rem, 6vw, 5.5rem) clamp(2.5rem, 4vw, 3.5rem);
	}
	h1 {
		max-width: 20ch;
		container-type: inline-size;
		overflow-wrap: anywhere;
	}
	/* An accented phrase can outgrow its line at larger text sizes. */
	@container (width < 7.5em) {
		h1 :global(span) {
			max-inline-size: 100%;
			font-size: min(1em, 21cqi);
			white-space: normal;
		}
		h1 :global(.rough-annotation) {
			display: none;
		}
	}
	/* About 55 characters a line at 18px: wide enough not to stack, short enough to read. */
	.page-hero-lead {
		max-width: 34rem;
		margin-top: 1.25rem;
		font-size: 1.0625rem;
		line-height: 1.65;
		text-wrap: pretty;
	}
	.page-hero-lead :global(p + p) {
		margin-top: 0.75rem;
	}
	@media (min-width: 640px) {
		.page-hero-lead {
			max-width: 36rem;
			margin-top: 1.5rem;
			font-size: 1.125rem;
		}
	}
	.page-hero-meta {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.5rem 1.25rem;
		margin-top: 1.25rem;
		font-size: 0.875rem;
		color: var(--muted-foreground);
	}
	.page-hero-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 1rem 1.5rem;
		margin-top: 2rem;
	}
	.page-hero-actions :global([data-slot='button']) {
		max-inline-size: 100%;
		height: auto;
		min-height: 3rem;
		padding-block: 0.25rem;
		white-space: normal;
	}
	[data-align='center'] .page-hero-main {
		text-align: center;
	}
	[data-align='center'] h1,
	[data-align='center'] .page-hero-lead {
		margin-inline: auto;
	}
	[data-align='center'] .page-hero-lead {
		text-wrap: balance;
	}
	[data-align='center'] .page-hero-actions,
	[data-align='center'] .page-hero-meta {
		justify-content: center;
	}
	.has-aside {
		display: grid;
		grid-auto-columns: minmax(0, 1fr);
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
