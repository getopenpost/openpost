<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { createQuery, keepPreviousData } from '@tanstack/svelte-query';
	import {
		searchQueryOptions,
		workspaceAccountsQueryOptions,
		type Finding,
		type FindingGroup
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import FilterSwitch from '#lib/components/filter-switch.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ListSearch from '#lib/components/list-search.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { queryAPI } from '#lib/query/api.ts';
	import { createDelayedVisibility } from '#lib/query/presentation.svelte.ts';
	import { searchQueryAPI } from '#lib/query/search.ts';
	import { findingKey } from '#lib/search/findings.ts';
	import { findingKinds, kindLabel } from '#lib/search/labels.ts';
	import { recentFindings } from '#lib/search/recent-findings.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import ResultRow from './result-row.svelte';
	import { choicesPath, readChoices, searchFor, type SearchChoices } from './search-url.ts';

	let { workspaceId }: { workspaceId: string } = $props();

	const previewRows = 5;
	const newestRows = 50;
	const allRows = 200;

	const choices = $derived(readChoices(page.url.searchParams));
	const asked = $derived(choices.text.trim());
	const timeZone = $derived(workspaceCtx.settings.timezone || 'UTC');
	const canEdit = $derived(Boolean(workspaceCtx.currentWorkspace?.can_edit));

	// The field leads and the address follows, so going back brings an older search with it.
	let text = $state(untrack(() => choices.text));
	let written = untrack(() => choices.text);
	$effect(() => {
		const next = choices.text;
		if (next === written) return;
		written = next;
		text = next;
	});
	let pause: ReturnType<typeof setTimeout> | undefined;
	function choose(change: Partial<SearchChoices>, replace = false) {
		clearTimeout(pause);
		const next = { ...choices, text, ...change };
		written = next.text.trim();
		void goto(resolveAppPath(choicesPath(next)), {
			replace,
			reset: false
		});
	}
	$effect(() => {
		if (text.trim() === untrack(() => choices.text.trim())) return;
		pause = setTimeout(() => choose({}, true), 200);
		return () => clearTimeout(pause);
	});

	const opened = Date.now();
	const search = $derived(searchFor(choices, opened));
	// Every kind at once gives the numbers beside each filter; one kind then gives its whole list.
	const overview = createQuery(() => ({
		...searchQueryOptions(searchQueryAPI, workspaceId, {
			...search,
			limit: choices.sort === 'newest' ? newestRows : previewRows
		}),
		placeholderData: asked ? keepPreviousData : undefined
	}));
	const single = createQuery(() => ({
		...searchQueryOptions(searchQueryAPI, workspaceId, {
			...search,
			kind: choices.kind === 'all' ? undefined : choices.kind,
			limit: allRows
		}),
		enabled: Boolean(workspaceId && asked) && choices.kind !== 'all',
		placeholderData: asked ? keepPreviousData : undefined
	}));
	const answer = $derived(choices.kind === 'all' ? overview : single);
	const accounts = createQuery(() => workspaceAccountsQueryOptions(queryAPI, workspaceId));

	const groups = $derived.by((): FindingGroup[] => {
		if (!asked) return [];
		if (choices.kind === 'all') return overview.data?.groups ?? [];
		const whole = (single.data?.groups ?? []).filter(({ kind }) => kind === choices.kind);
		if (whole.length || (single.data && !single.isPlaceholderData)) return whole;
		// The rows already on screen stay until the whole list arrives.
		return (overview.data?.groups ?? []).filter(({ kind }) => kind === choices.kind);
	});
	/** Newest first reads as one list. Best first keeps each kind together, best kind on top. */
	const timeline = $derived(
		choices.kind === 'all' && choices.sort === 'newest'
			? groups
					.flatMap(({ results }) => results)
					.sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at))
					.slice(0, newestRows)
			: null
	);
	const totals = $derived(
		new Map((overview.data?.groups ?? []).map((group) => [group.kind, group.total]))
	);
	const total = $derived(groups.reduce((sum, group) => sum + group.total, 0));
	const crowded = $derived(groups.some(({ more }) => more));
	const filtered = $derived(
		choices.kind !== 'all' || Boolean(choices.network) || choices.period !== 'any'
	);
	const waiting = createDelayedVisibility(
		() => Boolean(asked) && answer.isFetching && (answer.isPending || answer.isPlaceholderData),
		400
	);
	const summary = $derived.by(() => {
		if (!asked) return '';
		if (waiting.current) return m.editor_searching();
		if (!answer.data || !total) return '';
		if (answer.data.close) return m.search_close({ query: asked });
		if (crowded) return m.search_newest_only({ count: allRows });
		return total === 1
			? m.media_search_result_one({ query: asked })
			: m.common_results_for({ count: total, query: asked });
	});

	const kindOptions = $derived([
		{ value: 'all' as const, label: m.common_all() },
		...findingKinds
			.filter((kind) => kind !== 'note' || canEdit)
			.map((kind) => ({
				value: kind,
				label: kindLabel(kind),
				count: asked ? totals.get(kind) : undefined
			}))
	]);
	const networkOptions = $derived([
		{ value: 'all', label: m.common_all_networks() },
		...[
			...new Set([
				...(accounts.data ?? []).map(({ platform }) => platform),
				...(choices.network ? [choices.network] : [])
			])
		].map((platform) => ({ value: platform, label: getPlatformName(platform) }))
	]);
	const periodOptions = [
		{ value: 'any', label: m.search_period_any() },
		{ value: 'week', label: m.provider_health_week() },
		{ value: 'month', label: m.settings_instance_last_30_days() },
		{ value: 'year', label: m.search_period_year() }
	];
	const sortOptions = [
		{ value: 'best', label: m.grow_sort_best_match() },
		{ value: 'newest', label: m.common_newest() }
	];
	const selectClass = 'h-9 w-auto max-w-44 shrink-0 text-sm [@media(pointer:coarse)]:h-11';

	let container = $state<HTMLElement | null>(null);
	const field = () => container?.querySelector<HTMLInputElement>('input[type="search"]');
	const links = () => [...(container?.querySelectorAll<HTMLElement>('[data-finding] a') ?? [])];

	onMount(() => {
		if (!asked) field()?.focus();
	});

	$effect(() => recentFindings.use(workspaceId));

	/** Arrow keys walk from the field through every result and back. */
	function onkeydown(event: KeyboardEvent) {
		if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey) return;
		const target = event.target instanceof HTMLElement ? event.target : null;
		const inField = target === field();
		if (event.key === '/' && !target?.closest('input, textarea, [role="menu"]')) {
			event.preventDefault();
			field()?.select();
			return;
		}
		if (inField && event.key === 'Enter' && text.trim() !== asked) {
			event.preventDefault();
			choose({});
			return;
		}
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		const rows = links();
		const at = target ? rows.indexOf(target) : -1;
		if (!inField && at < 0) return;
		const next = event.key === 'ArrowDown' ? at + 1 : at - 1;
		if (inField && event.key === 'ArrowUp') return;
		event.preventDefault();
		if (next < 0) field()?.focus();
		else rows[next]?.focus();
	}
</script>

<svelte:head>
	<title>{asked || m.common_search()} · {appBranding.profile.display_name}</title>
</svelte:head>

{#snippet rows(results: readonly Finding[])}
	{#each results as finding (findingKey(finding))}
		<ResultRow {finding} {timeZone} {workspaceId} {canEdit} />
	{/each}
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions -- arrow keys move between the links inside -->
<div bind:this={container} {onkeydown} class="contents">
	<PageContainer title={m.common_search()}>
		<div class="grid grid-cols-1 gap-3">
			<ListSearch
				label={m.common_search()}
				placeholder={m.search_start_title()}
				bind:value={text}
				onclear={() => {
					text = '';
					choose({ text: '' });
					field()?.focus();
				}}
				clearLabel={m.posts_clear_search()}
				class="[&_input]:h-11 [&_input]:text-base"
			/>
			<div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
				<div class="hidden lg:block">
					<FilterSwitch
						label={m.media_type()}
						options={kindOptions}
						value={choices.kind}
						onchange={(kind) => choose({ kind })}
					/>
				</div>
				<div class="-mx-4 no-scrollbar flex min-w-0 gap-2 overflow-x-auto px-4 lg:mx-0 lg:px-0">
					<AppSelect
						class={`${selectClass} lg:hidden`}
						ariaLabel={m.media_type()}
						options={kindOptions.map(({ value, label }) => ({ value, label }))}
						value={choices.kind}
						onValueChange={(value) =>
							choose({ kind: findingKinds.find((kind) => kind === value) ?? 'all' })}
					/>
					<AppSelect
						class={selectClass}
						ariaLabel={m.engagement_filter_platform()}
						options={networkOptions}
						value={choices.network || 'all'}
						onValueChange={(value) => choose({ network: value === 'all' ? '' : value })}
					/>
					<AppSelect
						class={selectClass}
						ariaLabel={m.search_period_label()}
						options={periodOptions}
						value={choices.period}
						onValueChange={(value) =>
							choose({ period: readChoices(new URLSearchParams({ period: value })).period })}
					/>
					<AppSelect
						class={selectClass}
						ariaLabel={m.video_editor_scene_sort()}
						options={sortOptions}
						value={choices.sort}
						onValueChange={(value) => choose({ sort: value === 'newest' ? 'newest' : 'best' })}
					/>
				</div>
			</div>
			<p
				role="status"
				class="min-h-5 text-sm text-muted-foreground"
				dir="auto"
				data-testid="search-summary"
			>
				{summary}
			</p>
		</div>

		<div
			class="mt-2 grid grid-cols-1 gap-8"
			aria-busy={answer.isFetching}
			data-testid="search-results"
		>
			{#if !asked}
				{#if recentFindings.items.length}
					<section aria-labelledby="search-recent">
						<h2 id="search-recent" class="mb-1 text-base font-semibold">
							{m.command_palette_group_recent()}
						</h2>
						<ItemList>{@render rows(recentFindings.items)}</ItemList>
					</section>
				{:else}
					<EmptyState
						themeIconRole="search"
						title={m.search_start_title()}
						description={m.search_start_body()}
					/>
				{/if}
			{:else if answer.isError && !answer.data}
				<InlineNotice tone="error" message={toUserMessage(answer.error, m.search_failed())}>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={() => void answer.refetch()}
							>{m.common_retry()}</Button
						>
					{/snippet}
				</InlineNotice>
			{:else if answer.data && !groups.length && !answer.isPlaceholderData}
				<EmptyState
					themeIconRole="search"
					title={m.engagement_search_empty_title({ query: asked })}
					description={filtered ? m.search_no_results_filtered() : m.search_no_results()}
					actionLabel={filtered ? m.common_clear_filters() : undefined}
					onAction={() => choose({ kind: 'all', network: '', period: 'any' })}
				/>
			{:else if timeline}
				<ItemList>{@render rows(timeline)}</ItemList>
			{:else}
				{#each groups as group (group.kind)}
					<section aria-labelledby={`search-${group.kind}`}>
						{#if choices.kind === 'all'}
							<div class="mb-1 flex min-h-8 items-center justify-between gap-3">
								<h2 id={`search-${group.kind}`} class="text-base font-semibold">
									{kindLabel(group.kind)}
								</h2>
								{#if group.total > group.results.length}
									<Button
										variant="ghost"
										size="sm"
										class="[@media(pointer:coarse)]:min-h-11"
										aria-describedby={`search-${group.kind}`}
										onclick={() => choose({ kind: group.kind })}
										>{m.search_all_of_kind({
											count: group.more ? `${group.total}+` : group.total
										})}</Button
									>
								{/if}
							</div>
						{:else}
							<h2 id={`search-${group.kind}`} class="sr-only">{kindLabel(group.kind)}</h2>
						{/if}
						<ItemList>{@render rows(group.results)}</ItemList>
					</section>
				{/each}
			{/if}
		</div>
	</PageContainer>
</div>
