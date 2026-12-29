<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		title,
		note,
		empty = false,
		children,
		...rest
	}: {
		title: string;
		note?: Snippet;
		/** Nothing here: it stays visible, and takes one quiet line. */
		empty?: boolean;
		children: Snippet;
		'data-testid'?: string;
	} = $props();

	const id = $props.id();
</script>

<!-- The label sits in the margin and the posts beside it, so every time and picture lines up. -->
<section aria-labelledby={id} class="post-section" data-empty={empty || undefined} {...rest}>
	<h2 {id} class="post-section-name">
		<span class={empty ? 'font-medium text-muted-foreground' : 'font-semibold'}>{title}</span>
		{#if note}
			<span class="text-xs font-normal text-muted-foreground">{@render note()}</span>
		{/if}
	</h2>
	<div class="min-w-0 flex-1">{@render children()}</div>
</section>

<style>
	.post-section {
		display: flex;
		flex-direction: column;
		padding-block: 0.75rem 0.5rem;
	}
	:global(.post-section) + .post-section {
		border-block-start: 1px solid var(--border);
	}
	.post-section[data-empty] {
		flex-direction: row;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem 0.75rem;
		padding-block: 0.25rem;
	}
	.post-section-name {
		display: flex;
		max-width: 100%;
		flex-shrink: 0;
		flex-wrap: wrap;
		align-items: baseline;
		column-gap: 0.5rem;
		font-size: 0.875rem;
		line-height: 1.25rem;
	}

	@container (min-width: 48rem) {
		.post-section,
		.post-section[data-empty] {
			flex-direction: row;
			align-items: flex-start;
			gap: 1.5rem;
			padding-block: 0.25rem;
		}
		.post-section[data-empty] {
			align-items: center;
			padding-block: 0.125rem;
		}
		.post-section-name {
			width: 7.5rem;
			flex-direction: column;
		}
		/* Lines the label up with the first words beside it. */
		.post-section:not([data-empty]) .post-section-name {
			padding-block-start: 0.625rem;
		}
	}
</style>
