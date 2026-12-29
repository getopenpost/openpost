<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';

	interface Props {
		title: string;
		description?: string;
		meta?: Snippet;
		/** Switch between representations of the same data. */
		views?: Snippet;
		actions?: Snippet;
		actionLayout?: 'responsive' | 'inline';
		contentClass?: string;
		titleClass?: string;
		class?: string;
	}

	let {
		title,
		description,
		meta,
		views,
		actions,
		actionLayout = 'responsive',
		contentClass,
		titleClass,
		class: className
	}: Props = $props();
</script>

<header
	data-slot="page-header"
	data-theme-header
	data-testid="page-header"
	class={cn(
		'page-header flex min-w-0 flex-col',
		actionLayout === 'inline' && 'page-header-inline',
		className
	)}
>
	<div class={cn('min-w-0', contentClass)}>
		<h1 data-theme-type="title" data-app-title class={cn('min-w-0 break-words', titleClass)}>
			{title}
		</h1>
		{#if description}
			<p data-theme-type="body" class="mt-1 max-w-2xl text-muted-foreground">{description}</p>
		{/if}
		{#if meta}
			<div
				data-theme-type="metadata"
				class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground"
			>
				{@render meta()}
			</div>
		{/if}
	</div>

	{#if views}
		<div data-slot="page-header-views" class="page-header-views min-w-0">{@render views()}</div>
	{/if}
	{#if actions}
		<div
			data-slot="page-header-actions"
			class="page-header-actions flex w-full max-w-full min-w-0 flex-wrap items-center gap-2"
		>
			{@render actions()}
		</div>
	{/if}
</header>

<style>
	/* The row breaks before a word does, so enlarged text keeps both the title and its actions. */
	.page-header-inline {
		flex-flow: row wrap;
		align-items: center;
		justify-content: space-between;
	}
	.page-header-inline > :first-child {
		flex: 1 1 min-content;
		min-width: min-content;
		max-width: 100%;
	}
	.page-header-inline:has(> .page-header-views) > :first-child {
		flex-grow: 0;
	}
	.page-header-inline .page-header-actions {
		width: auto;
		max-width: 100%;
		min-width: 0;
		justify-content: flex-end;
	}
	/* The switch stays beside the title, so it holds its place from one view to the next. */
	.page-header-inline .page-header-views {
		margin-inline: 0.5rem auto;
	}

	@container (min-width: 44rem) {
		.page-header {
			flex-direction: row;
			align-items: center;
			justify-content: space-between;
		}

		.page-header > :first-child {
			min-width: min-content;
		}

		/* Actions that no longer fit beside the views take their own row instead of covering them. */
		.page-header:has(> .page-header-views) {
			flex-wrap: wrap;
		}

		.page-header-actions {
			width: auto;
			margin-inline-start: auto;
			justify-content: flex-end;
		}

		.page-header-views {
			flex-shrink: 0;
			margin-inline: 0.5rem auto;
		}
	}

	/* Everything on the title row is one height, whatever size the page asked for. */
	@media (min-width: 48rem) and (pointer: fine) {
		/* A button that opens a menu carries the trigger's slot instead of its own. */
		.page-header-actions
			:global(
				:is([data-slot='button'], [data-slot='dropdown-menu-trigger'], [data-slot='select-trigger'])
			) {
			height: var(--theme-control-height);
		}
		.page-header-actions
			:global(:is([data-slot='button'], [data-slot='dropdown-menu-trigger'])[class*='md:size-']) {
			width: var(--theme-control-height);
		}
	}
</style>
