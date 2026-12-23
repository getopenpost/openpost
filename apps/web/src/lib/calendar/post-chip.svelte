<script lang="ts">
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { CalendarItem } from './calendar-item.ts';
	import type { ChipVariant } from './day-layout.ts';
	import PostStateMark from './post-state-mark.svelte';

	/** What a post looks like on any calendar surface. The caller owns the button and its place. */
	let {
		item,
		time,
		variant = 'card',
		workspaceColor = ''
	}: {
		item: CalendarItem;
		time: string;
		variant?: ChipVariant;
		/** Set when posts of more than one workspace share the calendar. */
		workspaceColor?: string;
	} = $props();
</script>

{#snippet networks(limit: number)}
	{#each item.platforms.slice(0, limit) as platform (platform)}
		<PlatformIcon {platform} class="size-3 shrink-0" />
	{/each}
	{#if item.platforms.length > limit}<span class="text-[0.6875rem]"
			>+{item.platforms.length - limit}</span
		>{/if}
{/snippet}

<span
	class="chip"
	data-variant={variant}
	data-state={item.plan ? 'plan' : item.state}
	data-problem={item.plan?.problem ? '' : undefined}
>
	{#if workspaceColor}<i style:background-color={workspaceColor} aria-hidden="true"></i>{/if}
	<span class="meta">
		{#if item.plan?.problem}<ThemeIcon role="help" class="size-3 shrink-0" />
		{:else if item.plan?.kept}<ThemeIcon role="lock" class="size-3 shrink-0" />
		{:else if !item.plan}<PostStateMark state={item.state} class="size-3 shrink-0" />{/if}
		{#if item.state === 'failed'}<strong>{m.activity_status_failed()}</strong>{/if}
		<time datetime={item.occursAt}>{time}</time>
		{#if item.review?.prominent}<ProtectedIcon
				icon="pending"
				class="size-3 shrink-0 text-warning-foreground"
			/>{/if}
		{#if variant !== 'line'}<span class="networks">{@render networks(3)}</span>{/if}
	</span>
	<span class="title text-ui-start" dir="auto">{item.title}</span>
	{#if variant === 'line'}<span class="networks">{@render networks(1)}</span>{/if}
	{#if item.imageId && variant !== 'line'}
		<MediaPreviewImage mediaId={item.imageId} alt="" thumbnailSize="sm" class="picture" />
	{/if}
</span>

<style>
	.chip {
		container-type: inline-size;
		position: relative;
		display: grid;
		width: 100%;
		height: 100%;
		min-width: 0;
		grid-template-columns: minmax(0, 1fr) auto;
		align-content: center;
		align-items: center;
		column-gap: 0.375rem;
		overflow: hidden;
		border: 1px solid var(--border);
		border-radius: var(--radius-md);
		background: var(--card);
		padding-inline: 0.375rem;
		color: var(--card-foreground);
		font-size: 0.8125rem;
		line-height: 1.125rem;
		text-align: start;
		transition:
			background-color 120ms ease-out,
			border-color 120ms ease-out;
	}
	i {
		position: absolute;
		inset-block: 0.25rem;
		inset-inline-start: 1px;
		width: 3px;
		border-radius: 2px;
	}
	.meta,
	.networks {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.25rem;
		color: var(--muted-foreground);
		white-space: nowrap;
	}
	.meta {
		overflow: hidden;
	}
	.meta > :not(.networks) {
		flex-shrink: 0;
	}
	/* A network that does not fit whole wraps out of sight. */
	.meta .networks {
		height: 1.125rem;
		flex: 1;
		flex-wrap: wrap;
		margin-inline-start: 0.125rem;
		overflow: hidden;
	}
	/* Something must come first for the first network to wrap too. */
	.meta .networks::before {
		height: 1.125rem;
		margin-inline-end: -0.25rem;
		content: '';
	}
	.meta .networks > :global(*) {
		margin-block: 0.1875rem;
	}
	.meta .networks > span {
		margin-block: 0;
	}
	.meta time {
		font-variant-numeric: tabular-nums;
	}
	.title {
		min-width: 0;
		overflow: hidden;
		font-weight: 500;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	strong {
		font-weight: 600;
	}
	.chip :global(.picture) {
		width: 1.875rem;
		height: 1.875rem;
		border-radius: calc(var(--radius-md) - 3px);
		object-fit: cover;
	}

	[data-variant='line'] {
		grid-template-columns: auto minmax(0, 1fr) auto;
		column-gap: 0.25rem;
	}
	[data-variant='line'] .title {
		font-weight: 400;
	}
	[data-variant='card'] .meta,
	[data-variant='card'] .title {
		grid-column: 1;
	}
	[data-variant='card'] :global(.picture) {
		grid-row: 1 / 3;
		grid-column: 2;
	}
	/* The first line runs over the picture, so time and networks always have room. */
	[data-variant='tall'] .meta {
		grid-column: 1 / -1;
	}
	[data-variant='tall'] .title {
		display: -webkit-box;
		align-self: start;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		overflow-wrap: break-word;
		white-space: normal;
	}
	[data-variant='tall'] :global(.picture) {
		width: 2.25rem;
		height: 2.25rem;
	}

	/* A plan is an outline of a post. */
	[data-state='draft'] {
		border-style: dashed;
		border-color: color-mix(in oklch, var(--muted-foreground) 55%, transparent);
		background: transparent;
	}
	/* Not certain yet: an outline with a light dither, never a filled card. */
	[data-state='plan'] {
		--ink: var(--primary);
		z-index: 0;
		border-style: dashed;
		border-color: color-mix(in oklch, var(--ink) 70%, transparent);
		background: var(--card);
	}
	[data-state='plan']::before {
		content: '';
		position: absolute;
		z-index: -1;
		inset: 0;
		background-image: conic-gradient(
			color-mix(in oklch, var(--ink) 22%, transparent) 25%,
			transparent 0
		);
		background-size: calc(var(--dither-cell, 2px) * 2) calc(var(--dither-cell, 2px) * 2);
		mask-image: linear-gradient(to top, black, transparent 85%);
	}
	[data-state='plan'] .meta {
		color: var(--foreground);
	}
	[data-problem] {
		--ink: var(--warning-foreground);
	}
	[data-problem] .meta {
		color: var(--warning-foreground);
	}
	/* What is done steps back, but still reads. */
	[data-state='published'] {
		border-color: transparent;
		background: color-mix(in oklch, var(--muted) 75%, transparent);
	}
	:global(.dark) .chip[data-state='published'] {
		background: color-mix(in oklch, var(--muted) 35%, transparent);
	}
	.chip[data-state='published'] .title {
		color: var(--muted-foreground);
		font-weight: 400;
	}
	[data-state='failed'] {
		border-color: color-mix(in oklch, var(--destructive) 55%, transparent);
		background: color-mix(in oklch, var(--destructive) 9%, var(--card));
	}
	[data-state='failed'] .meta {
		color: var(--destructive);
	}
	[data-state='retrying'] {
		border-color: color-mix(in oklch, var(--warning-foreground) 35%, transparent);
		background: color-mix(in oklch, var(--warning) 55%, var(--card));
	}
	[data-state='retrying'] .meta {
		color: var(--warning-foreground);
	}

	:global(button:hover) > .chip {
		border-color: color-mix(in oklch, var(--foreground) 28%, var(--border));
	}

	/* Narrow chips keep the time; colour, outline and mark still say what failed. */
	@container (max-width: 9rem) {
		[data-variant='line'] strong,
		[data-variant='card'] .meta:has(~ :global(.picture)) strong {
			display: none;
		}
	}
	@container (max-width: 7.75rem) {
		strong,
		[data-variant='line'] .networks {
			display: none;
		}
	}
	@container (max-width: 6.5rem) {
		/* In a row this short the words say more; the order and the day view keep the time. */
		[data-variant='line'] time,
		.chip :global(.picture) {
			display: none;
		}
	}
	@container (max-width: 4rem) {
		.meta time {
			display: none;
		}
	}
</style>
