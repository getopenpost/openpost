<script lang="ts">
	import { issueQueueOptions } from '#lib/query/owner-issues.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import { Button } from '@openpost/ui/components/button';
	import { Badge } from '@openpost/ui/components/badge';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	import AppSelect from '#lib/components/app-select.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import ListSearch from '#lib/components/list-search.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatCount } from '#lib/format-number.ts';
	import { formatRelativeTime } from '#lib/relative-time.ts';
	import IssuesEditor from './IssuesEditor.svelte';
	import { priorities, sourceLabel, sources, states } from './issues.ts';

	let {
		feedback,
		userId,
		onCustomer,
		issueId
	}: {
		feedback: boolean;
		userId?: string;
		onCustomer: (userId: string) => void;
		issueId?: string;
	} = $props();

	let search = $state('');
	let applied = $state('');
	let source = $state('all');
	let priority = $state('all');
	let status = $state('active');
	let offset = $state(0);
	let selected = $state('');
	let open = $state(false);

	const stateChoices = $derived([
		{ value: 'active' as const, icon: 'inbox' as const, label: m.owner_issues_active() },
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

	const queue = createQuery(() => ({ ...issueQueueOptions(query), refetchInterval: 60_000 }));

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
		<Button variant="outline" onclick={() => show('')}
			><ThemeIcon role="add" />{feedback ? m.owner_inbox_feedback() : m.owner_issues_new()}</Button
		>
	</div>
	<div class="flex flex-wrap items-center gap-2">
		{#if !feedback}
			<AppSelect
				class="min-w-0 flex-[1_1_10rem]"
				ariaLabel={m.owner_issues_source()}
				options={[{ value: 'all', label: m.owner_filter_source(), icon: 'filter' }, ...sources()]}
				bind:value={source}
				onValueChange={firstPage}
			/>
		{/if}
		<AppSelect
			class="min-w-0 flex-[1_1_10rem]"
			ariaLabel={m.common_status()}
			options={[
				{ value: 'all', label: m.settings_team_all_statuses(), icon: 'filter' },
				...stateChoices
			]}
			bind:value={status}
			onValueChange={firstPage}
		/>
		<AppSelect
			class="min-w-0 flex-[1_1_10rem]"
			ariaLabel={m.owner_inbox_priority()}
			options={[
				{ value: 'all', label: m.owner_inbox_all_priorities(), icon: 'sort' },
				...priorities()
			]}
			bind:value={priority}
			onValueChange={firstPage}
		/>
		{#if count}<Button variant="ghost" size="sm" onclick={clearFilters}
				><ThemeIcon role="close" />{m.common_clear_filters()}</Button
			>{/if}
	</div>

	{#if queue.data && !feedback && (source === 'all' || source === 'github')}
		<p
			class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
			class:text-warning-foreground={queue.data.github_unavailable}
		>
			<ThemeIcon role="github" class="size-3.5 shrink-0" />
			{queue.data.github_unavailable
				? m.owner_github_delayed()
				: queue.data.github_synced_at
					? m.owner_github_synced({ when: formatRelativeTime(queue.data.github_synced_at) })
					: m.owner_github_syncing()}
		</p>
	{/if}

	{#if queue.isError}
		<InlineNotice tone="error" message={m.owner_issues_error()}>
			{#snippet actions()}<Button variant="outline" onclick={() => void queue.refetch()}
					>{m.common_retry()}</Button
				>{/snippet}
		</InlineNotice>
	{/if}
	{#if !queue.data && !queue.isError}
		<PageLoading label={m.owner_issues_loading()} />
	{:else if queue.data}
		{#if queue.data.issues?.length}
			<ItemList class="px-3">
				{#each queue.data.issues as issue (issue.id)}
					<ItemRow onclick={() => show(issue.id)} selected={open && selected === issue.id}>
						{#snippet title()}
							{@const level = priorities().find((item) => item.value === issue.priority)}
							<span class="min-w-0 grow">
								<span class="line-clamp-2 text-ui-start wrap-anywhere" dir="auto"
									>{issue.title}</span
								>
								<span
									class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-normal text-muted-foreground"
								>
									{#if level}
										<Badge
											tone={level.value === 'urgent'
												? 'destructive'
												: level.value === 'high'
													? 'warning'
													: 'neutral'}
										>
											<ThemeIcon role={level.icon} class="size-3.5" />{level.label}
										</Badge>
									{/if}
									<span>{states().find((item) => item.value === issue.state)?.label}</span>
									<span class="inline-flex items-center gap-1"
										><ThemeIcon
											role={sources().find((item) => item.value === issue.source)?.icon ??
												'feedback'}
											class="size-3.5"
										/>{sourceLabel(issue)}</span
									>
									{#if issue.impact}
										<span class="tabular-nums"
											>{issue.source === 'diagnostic'
												? m.owner_issues_installations()
												: m.owner_issues_impact()}
											{formatCount(issue.impact)}</span
										>
									{/if}
									{#if issue.occurrences > 1}
										<span class="tabular-nums"
											>{m.owner_issues_occurrences()} {formatCount(issue.occurrences)}</span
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
	<IssuesEditor bind:open {feedback} id={selected} {userId} {onCustomer} />
{/key}
