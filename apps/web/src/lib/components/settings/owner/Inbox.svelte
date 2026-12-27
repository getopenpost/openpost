<script lang="ts">
	import { listOptions } from '#lib/query/owner-inbox.ts';
	import { tick, untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import AppSelect from '#lib/components/app-select.svelte';

	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { formatDateTime, formatRelativeTime } from '#lib/relative-time.ts';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import InboxThread from './InboxThread.svelte';
	import {
		priorityOptions,
		statusOption,
		priorityLabel,
		statusLabel,
		statuses,
		type Filter,
		type Priority
	} from './inbox.ts';

	let {
		startNew = false,
		needsReply = false,
		userId,
		draft,
		onCustomer,
		onFeedback
	}: {
		startNew?: boolean;
		needsReply?: boolean;
		userId?: string;
		draft?: string;
		onCustomer: (userId: string) => void;
		onFeedback: (userId: string) => void;
	} = $props();

	let selected = $state('');
	let initialDraft = $state('');
	let finding = $state(untrack(() => startNew));
	let search = $state('');
	let query = $state('');
	let status = $state<Filter>(untrack(() => (needsReply ? 'needs_reply' : 'all')));
	let priority = $state<Priority | ''>('');
	let offset = $state(0);
	let input = $state<HTMLInputElement | null>(null);
	const filters = ['all', ...statuses, 'reminders'] as const;
	const filtered = $derived(status !== 'all' || priority !== '');
	const list = createQuery(() => ({
		...listOptions(query, finding ? 'customers' : status, finding ? '' : priority, offset),
		enabled: !selected && query === search.trim()
	}));

	$effect(() => {
		const value = search.trim();
		const timer = setTimeout(() => {
			query = value;
			offset = 0;
		}, 200);
		return () => clearTimeout(timer);
	});

	// A prepared draft belongs to its original recipient only. A second visit
	// never restores a message that was already sent.
	$effect(() => {
		const id = userId;
		const text = draft;
		selected = id ?? '';
		initialDraft = id ? (text ?? '') : '';
	});

	function chooseCustomer(value: boolean) {
		finding = value;
		search = query = '';
		offset = 0;
		void tick().then(() => input?.focus());
	}

	function clearFilters() {
		status = 'all';
		priority = '';
		offset = 0;
	}

	function back() {
		selected = '';
		initialDraft = '';

		void tick().then(() => input?.focus());
	}
</script>

{#if selected}
	{#key selected}
		<InboxThread userId={selected} draft={initialDraft} {onCustomer} {onFeedback} onBack={back} />
	{/key}
{:else}
	<div class="min-w-0 space-y-3">
		<div class="flex flex-wrap items-center gap-2">
			{#if finding}
				<Button variant="ghost" onclick={() => chooseCustomer(false)}
					><ThemeIcon role="arrow-left" />{m.common_back()}</Button
				>
				<h3 class="font-medium">{m.owner_inbox_pick()}</h3>
			{/if}
			<div class="relative min-w-0 grow basis-48">
				<ThemeIcon
					role="search"
					class="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
				/>
				<Input
					class="ps-9"
					bind:ref={input}
					type="search"
					bind:value={search}
					maxlength={160}
					aria-label={m.owner_inbox_search()}
					placeholder={m.owner_inbox_search()}
				/>
			</div>
			{#if !finding}
				<Button variant="focal" onclick={() => chooseCustomer(true)}
					><ThemeIcon role="send" />{m.notifications_event_new_message()}</Button
				>
			{/if}
		</div>
		{#if !finding}
			<div class="flex flex-wrap items-center gap-2">
				<AppSelect
					class="min-w-0 flex-[1_1_11rem]"
					ariaLabel={m.common_status()}
					bind:value={status}
					onValueChange={() => (offset = 0)}
					options={filters.map(statusOption)}
				/>
				<AppSelect
					class="min-w-0 flex-[1_1_11rem]"
					ariaLabel={m.owner_inbox_priority()}
					bind:value={priority}
					onValueChange={() => (offset = 0)}
					options={[
						{ value: '', label: m.owner_inbox_all_priorities(), icon: 'sort' },
						...priorityOptions()
					]}
				/>
				{#if filtered}<Button variant="ghost" size="sm" onclick={clearFilters}
						><ThemeIcon role="close" />{m.common_clear_filters()}</Button
					>{/if}
			</div>
		{/if}
		{#if list.isError}
			<InlineNotice tone="error" message={m.owner_inbox_load_failed()}>
				{#snippet actions()}<Button variant="outline" onclick={() => void list.refetch()}
						>{m.common_retry()}</Button
					>{/snippet}
			</InlineNotice>
		{/if}
		{#if list.isPending || query !== search.trim()}
			<PageLoading label={m.common_loading()} />
		{:else if list.data}
			{#if list.data.people.length}
				<ItemList class="mx-1">
					{#each list.data.people as person (person.user_id)}
						<ItemRow
							onclick={() => (selected = person.user_id)}
							targetLabel={person.name + ' ' + person.email}
						>
							{#snippet title()}
								<span class="flex w-full min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
									<span dir="auto" class="min-w-0 grow basis-36 truncate text-ui-start"
										>{person.name}</span
									>
									{#if person.test}<span
											class="rounded-md bg-muted px-2 py-1 text-xs font-medium text-muted-foreground"
											>{m.owner_active_test()}</span
										>{/if}
									{#if !finding}
										<span class="flex flex-wrap gap-x-2 text-xs">
											{#if person.priority !== 'normal'}<span>{priorityLabel(person.priority)}</span
												>{/if}
											<span class:text-muted-foreground={person.status !== 'needs_reply'}
												>{statusLabel(person.status)}</span
											>
											{#if person.last_message_at}<time
													class="font-normal text-muted-foreground"
													datetime={person.last_message_at}
													>{formatRelativeTime(person.last_message_at)}</time
												>{/if}
										</span>
									{/if}
									{#if !finding && person.follow_up_at}
										<span class="text-xs font-normal text-muted-foreground"
											>{m.owner_inbox_follow_up()} · {formatDateTime(person.follow_up_at)}</span
										>
									{/if}
								</span>
							{/snippet}
							{#snippet detail()}<bdi dir="auto" class="block truncate text-ui-start"
									>{finding || !person.last_message ? person.email : person.last_message}</bdi
								>{/snippet}
						</ItemRow>
					{/each}
				</ItemList>
			{:else}
				<EmptyState
					size="sm"
					themeIconRole={finding ? 'search' : 'inbox'}
					title={finding || filtered || query || offset
						? m.video_editor_transcript_search_empty()
						: m.messages_empty_title()}
				/>
			{/if}
			{#if offset || list.data.has_more}
				<div class="flex flex-wrap justify-end gap-2">
					{#if offset}<Button variant="outline" onclick={() => (offset = Math.max(0, offset - 50))}
							>{m.common_previous()}</Button
						>{/if}
					{#if list.data.has_more}<Button
							variant="outline"
							onclick={() => (offset += list.data?.people.length ?? 0)}>{m.common_next()}</Button
						>{/if}
				</div>
			{/if}
		{/if}
	</div>
{/if}
