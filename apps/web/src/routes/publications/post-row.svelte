<script lang="ts">
	import type { Snippet } from 'svelte';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import ItemRow from '#lib/components/item-row.svelte';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries, {
		type ObjectMenuEntry
	} from '#lib/components/object-menu-entries.svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { PostItem } from './post-item.ts';
	import PostPicture from '#lib/components/post-picture.svelte';

	interface Props {
		post: PostItem;
		/** The clock time, for lists that are read by when. */
		time?: string;
		entries: () => ObjectMenuEntry[];
		/** The post to look at first. */
		lead?: boolean;
		/** For rows with several lines under the words. */
		top?: boolean;
		detail?: Snippet;
		actions?: Snippet;
		/** The networks, on screens wide enough to line them up. */
		marks?: Snippet;
		trailing?: Snippet;
		/** Set while posts are being picked. */
		picked?: boolean;
		pickable?: boolean;
		onpick?: () => void;
	}

	let {
		post,
		time = '',
		entries,
		lead = false,
		top = false,
		detail,
		actions,
		marks,
		trailing,
		picked,
		pickable = true,
		onpick
	}: Props = $props();

	const id = $props.id();
	const words = $derived(post.words || m.common_untitled_post());
	const count = $derived(post.posts > 1 ? m.calendar_day_posts_summary({ count: post.posts }) : '');
	const picking = $derived(picked !== undefined);
	const href = $derived(resolveAppPath(`/publications/${encodeURIComponent(post.id)}`));
</script>

{#snippet leading()}
	<!-- Phones print the time above the words, so nothing is left here to keep a gap for. -->
	<div class={['flex items-center gap-3', !picking && 'max-sm:-me-3']}>
		{#if picking}
			<Checkbox
				checked={picked}
				disabled={!pickable}
				aria-label={m.batch_select_post()}
				aria-describedby={`${id}-words`}
				onCheckedChange={() => onpick?.()}
			/>
		{/if}
		{#if time}
			<span
				class={[
					'hidden w-[4.75rem] text-sm tabular-nums sm:block',
					lead ? 'font-medium text-foreground' : 'text-muted-foreground'
				]}>{time}</span
			>
		{/if}
	</div>
{/snippet}

<!-- Pictures keep one column after the words, so text-only posts need no placeholder. -->
{#snippet end()}
	{#if marks}<span class="relative z-1 hidden sm:flex">{@render marks()}</span>{/if}
	<span class="flex sm:w-10"><PostPicture publication={post.publication} class="size-10" /></span>
	{@render trailing?.()}
{/snippet}

{#snippet title()}
	<span class="flex min-w-0 flex-1 flex-col">
		{#if time || count}
			<span class="text-xs font-normal text-muted-foreground tabular-nums sm:hidden"
				>{[time, count].filter(Boolean).join(' · ')}</span
			>
		{/if}
		<span
			id={`${id}-words`}
			class={[
				'line-clamp-2 text-ui-start [overflow-wrap:anywhere] sm:line-clamp-1',
				lead && 'sm:text-base sm:leading-6',
				!post.words && 'text-muted-foreground'
			]}
			dir="auto">{words}</span
		>
	</span>
	{#if count}
		<span class="hidden shrink-0 text-xs font-normal text-muted-foreground sm:inline">{count}</span>
	{/if}
{/snippet}

{#snippet menu()}
	<ObjectActionsMenu
		label={m.publication_menu_actions_for({ title: words.slice(0, 40) })}
		entries={entries()}
	/>
{/snippet}

<ContextMenu.Root>
	<ContextMenu.Trigger>
		{#snippet child({ props })}
			<ItemRow
				{...props}
				data-post-id={post.id}
				class={['scroll-mt-4 scroll-mb-28', top ? 'items-start!' : 'max-sm:items-start!']}
				href={picking ? undefined : href}
				onclick={picking ? () => pickable && onpick?.() : undefined}
				selected={picked}
				leading={picking || time ? leading : undefined}
				{title}
				{detail}
				actions={picking ? undefined : actions}
				trailing={end}
				menu={picking ? undefined : menu}
			/>
		{/snippet}
	</ContextMenu.Trigger>
	<ContextMenu.Content class="min-w-52">
		<ObjectMenuEntries kind="context" entries={entries()} />
	</ContextMenu.Content>
</ContextMenu.Root>
