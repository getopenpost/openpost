<!-- Posts that were noticed, and what became of each on every account it goes to. -->
<script lang="ts">
	import {
		crosspostItemsMoving,
		type CrosspostItem,
		type CrosspostItemDestination,
		type SocialAccount
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import SectionLoading from '#lib/components/section-loading.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { crosspostItemsQuery, draftCopy } from '#lib/query/crossposts.ts';
	import { formatFullTimestamp, formatRelativeTime } from '#lib/relative-time.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { formatAccountPlatformLabel, getPlatformName } from '#lib/utils.ts';
	import { accountName } from './copy-text.ts';

	let {
		workspaceID,
		accounts,
		canEdit,
		expecting,
		quiet = false,
		hurry
	}: {
		workspaceID: string;
		accounts: readonly SocialAccount[];
		canEdit: boolean;
		/** New posts can appear, so an empty list says so and keeps looking. */
		expecting: boolean;
		/** Nothing was ever set up, so the section stays away until it has a post. */
		quiet?: boolean;
		/** Someone just asked to look for new posts. */
		hurry: () => boolean;
	} = $props();

	const posts = createInfiniteQuery(() => ({
		...crosspostItemsQuery(workspaceID),
		refetchInterval: ({ state }) =>
			hurry() ? 5_000 : crosspostItemsMoving(state.data) ? 20_000 : expecting ? 60_000 : false
	}));
	const items = $derived(posts.data?.pages.flatMap((page) => page.items) ?? []);
	const byID = $derived(new Map(accounts.map((account) => [account.id, account])));

	function stateLabel(state: CrosspostItemDestination['state']): string {
		switch (state) {
			case 'waiting':
				return m.common_waiting();
			case 'ask':
				return m.copies_needs_you();
			case 'scheduled':
				return m.calendar_status_scheduled();
			case 'copied':
				return m.common_copied();
			case 'skipped':
				return m.workflows_skipped();
			case 'failed':
				return m.activity_status_failed();
		}
	}

	/** What is true of the whole post. An account that says the same itself is not repeated. */
	function summary(item: CrosspostItem): string {
		if (item.reason && !item.destinations.some(({ reason }) => reason === item.reason))
			return item.state === 'skipped' ? m.copies_not_copied({ reason: item.reason }) : item.reason;
		if (item.destinations.length) return '';
		switch (item.state) {
			case 'waiting':
				return m.copies_still_writing();
			case 'copied':
			case 'partly':
				return '';
			default:
				return stateLabel(item.state);
		}
	}

	const canDraft = ({ state }: CrosspostItem) =>
		canEdit && ['skipped', 'partly', 'failed'].includes(state);

	let drafting = $state('');
	async function draft(item: CrosspostItem) {
		if (drafting) return;
		const ws = workspaceID;
		drafting = item.id;
		try {
			const id = await draftCopy(ws, item.id);
			if (ws !== workspaceID) return;
			ui.invalidatePublications({ workspaceId: ws, scopes: ['drafts'] }, { immediate: true });
			await goto(resolveAppPath(`/publications/${encodeURIComponent(id)}`));
		} catch (cause) {
			if (!isAbortError(cause) && ws === workspaceID)
				showToast(toUserMessage(cause, m.copies_draft_failed()), 'error');
		} finally {
			drafting = '';
		}
	}
</script>

{#snippet outcome(destination: CrosspostItemDestination)}
	{@const account = byID.get(destination.account_id)}
	{@const live = destination.state === 'copied' ? externalHref(destination.url) : undefined}
	{@const label = stateLabel(destination.state)}
	<li class="flex min-w-0 items-start gap-2.5">
		<SocialAccountAvatar
			name={accountName(account) || '?'}
			platform={account?.platform ?? ''}
			avatarUrl={account?.account_avatar_url}
			size="sm"
			class="mt-px shrink-0"
		/>
		<div class="min-w-0 flex-1 text-sm leading-6 wrap-anywhere">
			<p class="flex flex-wrap gap-x-3">
				<bdi class="min-w-0"
					>{account
						? formatAccountPlatformLabel(accountName(account), getPlatformName(account.platform))
						: m.copies_removed_account()}</bdi
				>
				{#if live}
					<!-- eslint-disable svelte/no-navigation-without-resolve -- a post on its own network -->
					<a class="copy-link" href={live} target="_blank" rel="noopener noreferrer"
						>{label}<ThemeIcon role="external-link" class="size-3.5 shrink-0" /></a
					>
					<!-- eslint-enable svelte/no-navigation-without-resolve -->
				{:else if destination.publication_id && ['ask', 'scheduled', 'failed'].includes(destination.state)}
					<a
						class={['copy-link', destination.state === 'failed' && 'text-destructive']}
						href={resolveAppPath(`/publications/${encodeURIComponent(destination.publication_id)}`)}
						>{label}</a
					>
				{:else}
					<span
						class={destination.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'}
						>{label}</span
					>
				{/if}
			</p>
			{#if destination.reason}
				<p class="text-muted-foreground">{destination.reason}</p>
			{/if}
		</div>
	</li>
{/snippet}

{#if !quiet || items.length}
	<section aria-labelledby="copied-posts" class="space-y-3">
		<h2 id="copied-posts" class="text-base font-semibold">{m.copies_recent()}</h2>
		{#if posts.isPending}
			<SectionLoading rows={3} height="h-20" />
		{:else if posts.error && !posts.data}
			<InlineNotice tone="error" message={toUserMessage(posts.error, m.copies_load_failed())}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => void posts.refetch()}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{:else if !items.length}
			<p class="text-sm text-muted-foreground">{m.copies_recent_empty()}</p>
		{:else}
			<ItemList aria-labelledby="copied-posts">
				{#each items as item (item.id)}
					{@const from = byID.get(item.origin_account_id)}
					{@const original = externalHref(item.source_url)}
					{@const note = summary(item)}
					{#snippet title()}
						<span
							id={`copied-${item.id}`}
							class="line-clamp-2 text-ui-start wrap-anywhere"
							dir="auto">{item.text || m.copies_no_text()}</span
						>
					{/snippet}
					{#snippet origin()}
						<bdi
							>{from
								? formatAccountPlatformLabel(accountName(from), getPlatformName(from.platform))
								: m.copies_removed_account()}</bdi
						>
						·
						<time datetime={item.posted_at} title={formatFullTimestamp(item.posted_at)}
							>{formatRelativeTime(item.posted_at)}</time
						>
					{/snippet}
					{#snippet body()}
						<p
							class="-mt-1.5 flex flex-wrap gap-x-3 text-xs leading-5 wrap-anywhere text-muted-foreground"
						>
							{#if original}
								<!-- eslint-disable svelte/no-navigation-without-resolve -- a post on its own network -->
								<a
									class="copy-link"
									href={original}
									target="_blank"
									rel="noopener noreferrer"
									aria-describedby={`copied-${item.id}`}
									><span>{@render origin()}</span><ThemeIcon
										role="external-link"
										class="size-3.5 shrink-0"
									/></a
								>
								<!-- eslint-enable svelte/no-navigation-without-resolve -->
							{:else}<span>{@render origin()}</span>{/if}
							{#if item.parts > 1}<span>{m.copies_thread({ count: item.parts })}</span>{/if}
						</p>
						{#if note}
							<p
								class={[
									'mt-2 text-sm leading-6 wrap-anywhere',
									item.state === 'failed' ? 'text-destructive' : 'text-muted-foreground'
								]}
							>
								{note}
							</p>
						{/if}
						{#if item.destinations.length}
							<ul class="mt-2 grid gap-1 [@media(pointer:coarse)]:gap-4">
								{#each item.destinations as destination (destination.account_id)}
									{@render outcome(destination)}
								{/each}
							</ul>
						{/if}
						{#if canDraft(item)}
							<Button
								class="mt-3"
								variant="outline"
								size="sm"
								disabled={Boolean(drafting)}
								aria-describedby={`copied-${item.id}`}
								onclick={() => void draft(item)}>{m.copies_make_draft()}</Button
							>
						{/if}
					{/snippet}
					<ItemRow class="py-4!" {title} {body} />
				{/each}
			</ItemList>
			{#if posts.hasNextPage}
				<Button
					variant="outline"
					size="sm"
					disabled={posts.isFetchingNextPage}
					onclick={() => void posts.fetchNextPage()}>{m.common_load_more()}</Button
				>
			{/if}
			{#if posts.isFetchNextPageError}
				<InlineNotice tone="error" message={toUserMessage(posts.error, m.copies_load_failed())} />
			{/if}
		{/if}
	</section>
{/if}

<style>
	.copy-link {
		position: relative;
		display: inline-flex;
		min-height: 0;
		align-items: center;
		gap: 0.25rem;
		border-radius: var(--theme-radius-sm);
		text-decoration: underline;
		text-decoration-color: color-mix(in oklab, currentcolor 30%, transparent);
		text-underline-offset: 4px;
	}
	.copy-link:hover {
		text-decoration-color: currentcolor;
	}
	.copy-link:focus-visible {
		outline: 2px solid var(--ring);
	}
	/* A full touch target that leaves the lines where they are. */
	@media (pointer: coarse) {
		.copy-link::after {
			position: absolute;
			inset: -0.625rem -0.25rem;
			content: '';
		}
	}
</style>
