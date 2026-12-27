<script lang="ts">
	import { issueQueueOptions } from '#lib/query/owner-issues.ts';
	import type { Snippet } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { Button } from '@openpost/ui/components/button';
	import * as Popover from '@openpost/ui/components/popover';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	import AppSelect from '#lib/components/app-select.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import ListSearch from '#lib/components/list-search.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatRelativeTime } from '#lib/relative-time.ts';
	import IssuesEditor from './IssuesEditor.svelte';
	import { number, priorities, sourceLabel, sources, states } from './issues.ts';

	let {
		feedback,
		userId,
		onCustomer,
		issueId,
		tools
	}: {
		feedback: boolean;
		userId?: string;
		onCustomer: (userId: string) => void;
		issueId?: string;
		tools?: Snippet<[string]>;
	} = $props();

	let search = $state('');
	let applied = $state('');
	let source = $state('all');
	let priority = $state('all');
	let status = $state('active');
	let offset = $state(0);
	let selected = $state('');
	let open = $state(false);
	const all = $derived({ value: 'all', label: m.common_all() });
	const stateChoices = $derived([
		{ value: 'active' as const, label: m.owner_issues_active() },
		...states()
	]);
	const count = $derived(
		Number(!feedback && source !== 'all') + Number(priority !== 'all') + Number(status !== 'active')
	);
	const query = $derived({
		feedback,
		user_id: userId || undefined,
		source: feedback ? undefined : sources().find((option) => option.value === source)?.value,
		priority: priorities().find((option) => option.value === priority)?.value,
		state: stateChoices.find((option) => option.value === status)?.value,
		search: applied || undefined,
		offset
	});

	const queue = createQuery(() => issueQueueOptions(query));

	function show(id: string) {
		selected = id;
		open = true;
	}

	function clearFilters() {
		source = priority = 'all';
		status = 'active';
		search = applied = '';
		offset = 0;
	}

	$effect(() => {
		const id = issueId;
		clearFilters();
		if (id) show(id);
		else if (feedback && userId) show('');
		else open = false;
	});

	$effect(() => {
		const term = search.trim().slice(0, 160);
		if (term === applied) return;
		const timer = setTimeout(() => {
			offset = 0;
			applied = term;
		}, 250);
		return () => clearTimeout(timer);
	});

	function firstPage() {
		offset = 0;
	}
</script>

<section class="min-w-0 space-y-3 text-sm">
	<div class="flex min-w-0 flex-wrap items-center gap-2">
		<ListSearch
			label={feedback ? m.owner_issues_search_feedback() : m.owner_issues_search()}
			bind:value={search}
			onclear={() => (search = '')}
			class="min-w-0 flex-[1_1_12rem]"
		/>
		<Popover.Root>
			<Popover.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="outline">
						<ThemeIcon role="filter" />{m.common_filters()}{#if count}
							({count}){/if}
					</Button>
				{/snippet}
			</Popover.Trigger>
			<Popover.Content align="end" class="grid w-64 max-w-[calc(100vw-2rem)] gap-3">
				{#if !feedback}
					<div class="grid min-w-0 gap-1">
						<span class="text-xs text-muted-foreground">{m.owner_issues_source()}</span>
						<AppSelect
							ariaLabel={m.owner_issues_source()}
							options={[all, ...sources()]}
							bind:value={source}
							onValueChange={firstPage}
						/>
					</div>
				{/if}
				<div class="grid min-w-0 gap-1">
					<span class="text-xs text-muted-foreground">{m.common_status()}</span>
					<AppSelect
						ariaLabel={m.common_status()}
						options={[all, ...stateChoices]}
						bind:value={status}
						onValueChange={firstPage}
					/>
				</div>
				<div class="grid min-w-0 gap-1">
					<span class="text-xs text-muted-foreground">{m.owner_inbox_priority()}</span>
					<AppSelect
						ariaLabel={m.owner_inbox_priority()}
						options={[all, ...priorities()]}
						bind:value={priority}
						onValueChange={firstPage}
					/>
				</div>
				<Button variant="ghost" onclick={clearFilters}>{m.common_reset()}</Button>
			</Popover.Content>
		</Popover.Root>
		<Button variant="outline" onclick={() => show('')}
			>{feedback ? m.owner_inbox_feedback() : m.owner_issues_new()}</Button
		>
	</div>

	{#if queue.isError}
		<InlineNotice tone="error" message={m.owner_issues_error()}>
			{#snippet actions()}<Button variant="outline" onclick={() => void queue.refetch()}
					>{m.common_retry()}</Button
				>{/snippet}
		</InlineNotice>
	{:else if !queue.data}
		<PageLoading label={m.owner_issues_loading()} />
	{:else}
		{#if queue.data.issues?.length}
			<ItemList class="px-3">
				{#each queue.data.issues as issue (issue.id)}
					<ItemRow onclick={() => show(issue.id)} selected={open && selected === issue.id}>
						{#snippet title()}
							<span class="min-w-0 grow">
								<span class="line-clamp-2 text-ui-start wrap-anywhere" dir="auto"
									>{issue.title}</span
								>
								<span
									class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-muted-foreground"
								>
									<span
										class:font-medium={issue.priority === 'urgent' || issue.priority === 'high'}
										class:text-foreground={issue.priority === 'urgent' || issue.priority === 'high'}
									>
										{priorities().find((item) => item.value === issue.priority)?.label}
									</span>
									<span>{states().find((item) => item.value === issue.state)?.label}</span>
									<span>{sourceLabel(issue)}</span>
									{#if issue.impact}
										<span class="tabular-nums"
											>{issue.source === 'diagnostic'
												? m.owner_issues_installations()
												: m.owner_issues_impact()}
											{number(issue.impact)}</span
										>
									{/if}
									{#if issue.occurrences > 1}
										<span class="tabular-nums"
											>{m.owner_issues_occurrences()} {number(issue.occurrences)}</span
										>
									{/if}
									<time class="ms-auto" datetime={issue.last_seen}
										>{formatRelativeTime(issue.last_seen)}</time
									>
								</span>
							</span>
						{/snippet}
					</ItemRow>
				{/each}
			</ItemList>
		{:else}
			<EmptyState
				size="sm"
				themeIconRole="search"
				title={feedback ? m.owner_issues_empty_feedback() : m.owner_issues_empty()}
				actionLabel={count || applied ? m.common_reset() : undefined}
				onAction={clearFilters}
			/>
		{/if}
		{#if offset || queue.data.more}
			<div class="flex flex-wrap gap-2">
				{#if offset}<Button variant="outline" onclick={() => (offset = Math.max(0, offset - 40))}
						>{m.common_previous()}</Button
					>{/if}
				{#if queue.data.more}<Button variant="outline" onclick={() => (offset += 40)}
						>{m.common_next()}</Button
					>{/if}
			</div>
		{/if}
	{/if}
</section>

{#key JSON.stringify([feedback, userId, selected])}
	<IssuesEditor bind:open {feedback} id={selected} {userId} {onCustomer} {tools} />
{/key}
