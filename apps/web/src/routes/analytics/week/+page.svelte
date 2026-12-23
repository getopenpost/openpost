<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { createQuery, keepPreviousData } from '@tanstack/svelte-query';
	import { weekQueryOptions } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { weekQueryAPI } from '#lib/query/week.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import Recap from './recap.svelte';
	import { neighbourWeek, weekPeriod } from './week-story.ts';

	const workspace = $derived(workspaceCtx.currentWorkspace);
	const workspaceId = $derived(workspace?.id ?? '');
	const date = $derived(page.url.searchParams.get('week') ?? '');
	const query = createQuery(() => ({
		...weekQueryOptions(weekQueryAPI, workspaceId, date),
		// The week on screen stays while its neighbour loads, but never another workspace's.
		placeholderData: (previous, previousQuery) =>
			previousQuery?.queryKey.includes(workspaceId) ? keepPreviousData(previous) : undefined
	}));
	const week = $derived(query.data);
	const before = $derived(week && neighbourWeek(week, -1));
	const after = $derived(week && neighbourWeek(week, 1));

	function open(start: string | undefined) {
		if (!start) return;
		void goto(resolveAppPath(`/analytics/week?week=${start}`), {
			replace: true,
			reset: false
		});
	}

	function write() {
		if (ui.startNewPost()) void goto(resolveAppPath('/'));
	}
</script>

<svelte:head><title>{m.week_title()} · {appBranding.profile.display_name}</title></svelte:head>

{#snippet actions()}
	{#if week?.earliest}
		<div class="-me-2.5 flex min-w-0 items-center sm:me-0 sm:gap-1" data-testid="week-choice">
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label={m.calendar_previous_week()}
				disabled={!before}
				onclick={() => open(before)}><ThemeIcon role="chevron-left" class="size-4" /></Button
			>
			<p class="text-center text-sm font-medium tabular-nums sm:min-w-28" aria-live="polite">
				{weekPeriod(week)}
			</p>
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label={m.calendar_next_week()}
				disabled={!after}
				onclick={() => open(after)}><ThemeIcon role="chevron-right" class="size-4" /></Button
			>
		</div>
	{/if}
{/snippet}

<PageContainer
	title={m.week_title()}
	{actions}
	headerActionLayout="inline"
	contentLayout="fill"
	loading={!workspaceId || query.isPending}
	loadingLayout="dashboard"
>
	{#if query.isError && !week}
		<InlineNotice tone="error" message={toUserMessage(query.error, m.week_load_failed())}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => query.refetch()}
					>{m.common_retry()}</Button
				>
			{/snippet}
		</InlineNotice>
	{:else if week && !week.earliest}
		<EmptyState
			themeIconRole="calendar"
			size="lg"
			title={m.week_empty_title()}
			description={m.week_empty_body()}
			actionLabel={workspace?.can_edit ? m.ideate_unavailable_action() : undefined}
			onAction={write}
		/>
	{:else if week}
		{#key workspaceId}
			<Recap {week} {workspaceId} onwrite={workspace?.can_edit ? write : undefined} />
		{/key}
	{/if}
</PageContainer>
