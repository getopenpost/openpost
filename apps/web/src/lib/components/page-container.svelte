<script lang="ts">
	import type { ComponentProps, Snippet } from 'svelte';
	import PageHeader from '#lib/components/page-header.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { createDelayedVisibility } from '#lib/query/presentation.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	type PageLoadingProps = ComponentProps<typeof PageLoading>;

	interface Props {
		title: string;
		description?: string;
		actions?: Snippet;
		/** Keep a single compact action beside the title at phone widths. */
		headerActionLayout?: 'responsive' | 'inline';
		/** Switch between representations of the same data, on the title row. */
		views?: Snippet;
		/** Tabs. They remain usable while content loads. */
		navigation?: Snippet;
		/** Search and filters. They share the navigation row when it is wide enough. */
		tools?: Snippet;
		/** `narrow` for forms and reading, `wide` for grids and boards, `full` for canvases. */
		width?: 'narrow' | 'default' | 'wide' | 'full';
		loading?: boolean;
		loadingMessage?: string;
		loadingLayout?: PageLoadingProps['layout'];
		loadingVariant?: PageLoadingProps['variant'];
		loadingItems?: number;
		/** Mount content during its first load so child reads can start behind the page placeholder. */
		mountWhileLoading?: boolean;
		/** Render only the content when the page is embedded in another shell. */
		embedded?: boolean;
		/** Let a canvas or calendar own scrolling within the remaining page height. */
		contentLayout?: 'document' | 'fill';
		children?: Snippet;
	}

	let {
		title,
		description,
		actions,
		headerActionLayout = 'responsive',
		views,
		navigation,
		tools,
		width = 'default',
		loading = false,
		loadingMessage = m.common_loading(),
		loadingLayout = 'list',
		loadingVariant = 'profile',
		loadingItems = 4,
		mountWhileLoading = false,
		embedded = false,
		contentLayout = 'document',
		children
	}: Props = $props();

	const loadingPlaceholder = createDelayedVisibility(() => loading);
</script>

{#snippet pageBody()}
	{#if tools}
		<div
			data-slot="page-bar"
			data-theme-type="body"
			class="page-bar"
			class:page-bar-tabs={navigation}
		>
			{#if navigation}
				<div data-slot="page-navigation" class="page-navigation">{@render navigation()}</div>
			{/if}
			<div data-slot="page-tools" class="page-tools">{@render tools()}</div>
		</div>
	{:else if navigation}
		<div data-slot="page-navigation" data-theme-type="body" class="min-w-0 empty:hidden">
			{@render navigation()}
		</div>
	{/if}
	<div data-slot="page-content" data-theme-type="body" class="min-w-0" aria-busy={loading}>
		{#if loading && loadingPlaceholder.current}
			<PageLoading
				layout={loadingLayout}
				variant={loadingVariant}
				label={loadingMessage}
				items={loadingItems}
				defer={false}
			/>
		{/if}
		{#if mountWhileLoading}
			<div data-slot="page-mounted-content" class="min-w-0" hidden={loading}>
				{#if children}{@render children()}{/if}
			</div>
		{:else if !loading && children}
			{@render children()}
		{/if}
	</div>
{/snippet}

{#if embedded}
	{@render pageBody()}
{:else}
	<div
		data-slot="page-container"
		data-content-layout={contentLayout}
		data-width={width}
		data-theme-content
		style="container-type: inline-size;"
	>
		<PageHeader {title} {description} {views} {actions} actionLayout={headerActionLayout} />
		{@render pageBody()}
	</div>
{/if}

<style>
	.page-bar {
		display: flex;
		min-width: 0;
		flex-direction: column;
		gap: 0.75rem;
	}
	.page-tools {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.5rem;
	}

	.page-navigation {
		min-width: 0;
	}

	/* Tools sit beside the tabs when they fit, and take their own row when they do not. */
	.page-bar-tabs {
		flex-flow: row wrap;
		align-items: stretch;
		column-gap: 1rem;
	}
	.page-bar-tabs .page-navigation {
		position: relative;
		flex: 1000 0 auto;
		max-width: 100%;
	}
	.page-bar-tabs .page-tools {
		flex: 1 1 auto;
		justify-content: flex-end;
	}
	/* The tabs' hairline carries on under tools in the same row. */
	:global([data-theme-tabs='underline']) .page-bar-tabs .page-navigation::after {
		content: '';
		position: absolute;
		inset-block-end: 0;
		inset-inline-start: 100%;
		inline-size: calc(100cqw - 100%);
		block-size: 1px;
		background: var(--border);
	}
</style>
