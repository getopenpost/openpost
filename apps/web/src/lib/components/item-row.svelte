<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLLiAttributes } from 'svelte/elements';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import ObjectActionsMenu from './object-actions-menu.svelte';
	import ObjectMenuEntries, { type ObjectMenuEntry } from './object-menu-entries.svelte';

	interface Props extends Omit<HTMLLiAttributes, 'onclick' | 'title' | 'children'> {
		/** Opens the item. The link covers the row; actions stay on top of it. */
		href?: string;
		/** Opens the item without a page of its own. */
		onclick?: (event: MouseEvent) => void;
		/** Checkbox, avatar, thumbnail or icon. */
		leading?: Snippet;
		/** Hides the leading part and its gap on phones. */
		leadingFromSm?: boolean;
		title: Snippet;
		/** One quiet line under the title. */
		detail?: Snippet;
		/** What one line cannot hold, such as an outcome for each account. Its controls stay on top. */
		body?: Snippet;
		/** Shown on hover and keyboard focus, always on touch. Their space is reserved. */
		actions?: Snippet;
		/** Status, date or number. Digits line up between rows. */
		trailing?: Snippet;
		/** Controls that never hide, such as a copy button. They sit before the "…" menu. */
		menu?: Snippet;
		/** One list for the "…" button and the right-click menu. */
		entries?: () => ObjectMenuEntry[];
		/** Names the "…" button. */
		menuLabel?: string;
		/** Set on the link or button that opens the item, for returning focus to it. */
		targetId?: string;
		/** Names what opening does, when the title alone does not. */
		targetLabel?: string;
		selected?: boolean;
		busy?: boolean;
	}

	let {
		href,
		onclick,
		leading,
		leadingFromSm = false,
		title,
		detail,
		body,
		actions,
		trailing,
		menu,
		entries,
		menuLabel = '',
		targetId,
		targetLabel,
		selected = false,
		busy = false,
		class: className,
		...rest
	}: Props = $props();
	const listed = $derived(entries?.() ?? []);
</script>

{#snippet row(trigger: Record<string, unknown>)}
	<li
		{...rest}
		{...trigger}
		data-slot="item-row"
		class={['item-row', className]}
		data-selected={selected || undefined}
		aria-busy={busy}
	>
		{#if leading}<div
				class={['item-control flex shrink-0 items-center', leadingFromSm && 'max-sm:hidden']}
			>
				{@render leading()}
			</div>{/if}
		<div class="min-w-0 flex-1">
			<!-- eslint-disable svelte/no-navigation-without-resolve -- callers pass resolved paths -->
			{#if href}
				<a {href} {onclick} id={targetId} aria-label={targetLabel} class="item-target"
					>{@render title()}</a
				>
			{:else if onclick}
				<button type="button" {onclick} id={targetId} aria-label={targetLabel} class="item-target"
					>{@render title()}</button
				>
			{:else}
				<div class="item-title">{@render title()}</div>
			{/if}
			<!-- eslint-enable svelte/no-navigation-without-resolve -->
			{#if detail}
				<p class="mt-0.5 truncate text-xs text-muted-foreground">{@render detail()}</p>
			{/if}
			{#if body}<div class="item-control mt-2">{@render body()}</div>{/if}
		</div>
		{#if actions}
			<div class="item-control item-actions flex max-w-full shrink-0 flex-wrap items-center gap-1">
				{@render actions()}
			</div>
		{/if}
		{#if trailing}
			<div class="flex shrink-0 items-center gap-2 text-sm text-muted-foreground tabular-nums">
				{@render trailing()}
			</div>
		{/if}
		{#if menu || listed.length}
			<div class="item-control -me-2 flex shrink-0 items-center">
				{@render menu?.()}
				{#if listed.length}<ObjectActionsMenu label={menuLabel} entries={listed} />{/if}
			</div>
		{/if}
	</li>
{/snippet}

{#if listed.length}
	<ContextMenu.Root>
		<ContextMenu.Trigger>
			{#snippet child({ props })}{@render row(props)}{/snippet}
		</ContextMenu.Trigger>
		<ContextMenu.Content class="min-w-52">
			<ObjectMenuEntries kind="context" entries={listed} />
		</ContextMenu.Content>
	</ContextMenu.Root>
{:else}
	{@render row({})}
{/if}

<style>
	/* The fill reaches past the text, so titles share the page's edge at rest. */
	.item-row {
		position: relative;
		display: flex;
		flex-wrap: wrap;
		min-height: 3.5rem;
		align-items: center;
		gap: 0.375rem 0.75rem;
		margin-inline: -0.75rem;
		padding: 0.5rem 0.75rem;
		border-radius: var(--theme-radius-md);
		background: var(--item-fill, transparent);
		box-shadow: inset 0 0 0 1px var(--item-border, transparent);
	}

	:global(.item-row) + .item-row::before {
		position: absolute;
		inset: 0 0.75rem auto;
		height: 1px;
		background: var(--item-line, var(--border));
		content: '';
	}

	.item-target,
	.item-title {
		display: flex;
		width: 100%;
		min-width: 0;
		/* The overlay is the touch target, so the title keeps its own height. */
		min-height: 0;
		align-items: center;
		gap: 0.5rem;
		font-size: 0.875rem;
		font-weight: 500;
		line-height: 1.25rem;
		text-align: start;
		outline: none;
	}

	.item-target::after {
		position: absolute;
		inset: 0;
		border-radius: inherit;
		content: '';
	}

	.item-target:focus-visible::after {
		border-radius: var(--theme-radius-md);
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}

	.item-target:active::after {
		background: color-mix(in oklab, var(--foreground) 4%, transparent);
		border-radius: var(--theme-radius-md);
	}

	.item-control {
		position: relative;
		z-index: 1;
	}

	.item-row[data-selected] {
		background: color-mix(in oklab, var(--primary) 9%, transparent);
	}

	@media (hover: hover) and (pointer: fine) {
		.item-row:not([data-selected]):has(.item-target):hover {
			background: color-mix(in oklab, var(--foreground) 4%, transparent);
		}

		/* A filled row stands clear of its hairlines. */
		.item-row:has(.item-target):hover::before,
		.item-row:has(.item-target):hover + :global(.item-row)::before {
			opacity: 0;
		}

		.item-actions {
			opacity: 0;
			transition: opacity 120ms ease-out;
		}

		.item-row:is(:hover, :has(:focus-visible)) .item-actions,
		.item-actions:has(:global([aria-expanded='true'])) {
			opacity: 1;
		}
	}

	.item-row[data-selected]::before,
	.item-row[data-selected] + :global(.item-row)::before {
		opacity: 0;
	}

	@media (forced-colors: active) {
		.item-row[data-selected] {
			outline: 2px solid Highlight;
			outline-offset: -2px;
		}
	}
</style>
