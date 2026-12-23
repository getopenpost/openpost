<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { IconComponent } from '#lib/component-types.ts';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { cn } from '#lib/utils.ts';

	interface Props {
		title: string;
		icon?: IconComponent;
		/** Drawn beside an eyebrow only. A title stands alone; the sidebar already shows its icon. */
		themeIconRole?: ThemeIconRole;
		eyebrow?: string;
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
		icon: Icon,
		themeIconRole,
		eyebrow,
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
		{#if eyebrow}
			<div data-theme-type="label" class="mb-1 flex items-center gap-2 text-muted-foreground">
				{#if themeIconRole}
					<ThemeIcon role={themeIconRole} class="size-4 shrink-0" />
				{:else if Icon}
					<Icon class="size-4 shrink-0" />
				{/if}
				<span>{eyebrow}</span>
			</div>
		{/if}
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
			class="page-header-actions flex w-full shrink-0 flex-wrap items-center gap-2"
		>
			{@render actions()}
		</div>
	{/if}
</header>

<style>
	.page-header-inline {
		flex-direction: row;
		align-items: center;
		justify-content: space-between;
	}
	.page-header-inline .page-header-actions {
		width: auto;
		justify-content: flex-end;
	}

	@container (min-width: 44rem) {
		.page-header {
			flex-direction: row;
			align-items: center;
			justify-content: space-between;
		}

		.page-header-actions {
			width: auto;
			justify-content: flex-end;
		}

		.page-header-views {
			margin-inline: 0.5rem auto;
		}
	}

	/* Everything on the title row is one height, whatever size the page asked for. */
	@media (min-width: 48rem) and (pointer: fine) {
		.page-header-actions :global(:is([data-slot='button'], [data-slot='select-trigger'])) {
			height: var(--theme-control-height);
		}
		.page-header-actions :global([data-slot='button'][class*='md:size-']) {
			width: var(--theme-control-height);
		}
	}
</style>
