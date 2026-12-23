<script lang="ts">
	import type { ComponentProps, Snippet } from 'svelte';
	import type { IconComponent } from '#lib/component-types.ts';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import PageHeader from '#lib/components/page-header.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { createDelayedVisibility } from '#lib/query/presentation.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';

	type PageLoadingProps = ComponentProps<typeof PageLoading>;

	interface Props {
		title: string;
		icon?: IconComponent;
		themeIconRole?: ThemeIconRole;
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
		icon: Icon,
		themeIconRole,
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
				<div data-slot="page-navigation" class="min-w-0 flex-1">{@render navigation()}</div>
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
		<PageHeader
			{title}
			icon={Icon}
			{themeIconRole}
			{description}
			{views}
			{actions}
			actionLayout={headerActionLayout}
		/>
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

	/* One row: the tabs' hairline carries on under the tools. */
	@container (min-width: 48rem) {
		.page-bar {
			flex-direction: row;
			align-items: stretch;
			gap: 0;
		}
		.page-bar-tabs .page-tools {
			flex: 0 1 auto;
			justify-content: flex-end;
			padding-inline-start: 1rem;
		}
		.page-bar:not(.page-bar-tabs) .page-tools {
			flex: 1;
		}
		:global([data-theme-tabs='underline']) .page-bar-tabs .page-tools {
			box-shadow: inset 0 -1px 0 var(--border);
			padding-block-end: 0.375rem;
		}
	}
</style>
