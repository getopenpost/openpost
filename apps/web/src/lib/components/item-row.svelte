<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLLiAttributes } from 'svelte/elements';

	interface Props extends Omit<HTMLLiAttributes, 'onclick' | 'title' | 'children'> {
		/** Opens the item. The link covers the row; actions stay on top of it. */
		href?: string;
		/** Opens the item without a page of its own. */
		onclick?: (event: MouseEvent) => void;
		/** Checkbox, avatar, thumbnail or icon. */
		leading?: Snippet;
		title: Snippet;
		/** One quiet line under the title. */
		detail?: Snippet;
		/** Shown on hover and keyboard focus, always on touch. Their space is reserved. */
		actions?: Snippet;
		/** Status, date or number. Digits line up between rows. */
		trailing?: Snippet;
		/** Controls that never hide, such as the "…" menu. */
		menu?: Snippet;
		selected?: boolean;
		busy?: boolean;
	}

	let {
		href,
		onclick,
		leading,
		title,
		detail,
		actions,
		trailing,
		menu,
		selected = false,
		busy = false,
		class: className,
		...rest
	}: Props = $props();
</script>

<li
	{...rest}
	data-slot="item-row"
	class={['item-row', className]}
	data-selected={selected || undefined}
	aria-busy={busy}
>
	{#if leading}<div class="item-control flex shrink-0 items-center">{@render leading()}</div>{/if}
	<div class="min-w-0 flex-1">
		<!-- eslint-disable svelte/no-navigation-without-resolve -- callers pass resolved paths -->
		{#if href}
			<a {href} {onclick} class="item-target">{@render title()}</a>
		{:else if onclick}
			<button type="button" {onclick} class="item-target">{@render title()}</button>
		{:else}
			<div class="item-title">{@render title()}</div>
		{/if}
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
		{#if detail}
			<p class="mt-0.5 truncate text-xs text-muted-foreground">{@render detail()}</p>
		{/if}
	</div>
	{#if actions}
		<div class="item-control item-actions flex shrink-0 items-center gap-1">
			{@render actions()}
		</div>
	{/if}
	{#if trailing}
		<div class="flex shrink-0 items-center gap-2 text-sm text-muted-foreground tabular-nums">
			{@render trailing()}
		</div>
	{/if}
	{#if menu}<div class="item-control -me-2 flex shrink-0 items-center">{@render menu()}</div>{/if}
</li>

<style>
	/* The fill reaches past the text, so titles share the page's edge at rest. */
	.item-row {
		position: relative;
		display: flex;
		min-height: 3.5rem;
		align-items: center;
		gap: 0.75rem;
		margin-inline: -0.75rem;
		padding: 0.5rem 0.75rem;
		border-radius: var(--theme-radius-md);
	}

	:global(.item-row) + .item-row::before {
		position: absolute;
		inset: 0 0.75rem auto;
		height: 1px;
		background: var(--border);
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
