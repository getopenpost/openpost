<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		publicationReviewInboxQueryOptions,
		todayQueryOptions,
		workspaceAccountsQueryOptions,
		workspaceSetupQueryOptions
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { canReviewInWorkspace } from '#lib/app-navigation.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { showToast } from '#lib/toast.ts';
	import { shortDraftTitle } from '#lib/calendar/draft-plan.ts';
	import { scheduleDraftAt } from '#lib/calendar/schedule-draft.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { publicationPreviewText } from '#lib/publication-preview.ts';
	import { publicationInvalidationForWorkspace } from '#lib/publication-invalidation.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { publicationReviewQueryAPI } from '#lib/query/publication-reviews.ts';
	import { todayQueryAPI } from '#lib/query/today.ts';
	import { workspaceSettingsQueryAPI } from '#lib/query/workspace-settings.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import FirstSteps from '../publications/first-steps.svelte';
	import { FirstStepsMemory } from '../publications/first-steps.svelte.ts';
	import { PostCommands } from '../publications/post-commands.svelte.ts';
	import PostDialogs from '../publications/post-dialogs.svelte';
	import { postItem, type Publication } from '../publications/post-item.ts';
	import { reschedulePost } from '../publications/post-moves.ts';
	import { isGoingOut } from '../publications/post-timeline.ts';
	import DayLine from './day-line.svelte';
	import IdeaCard from './idea.svelte';
	import NeedsYou from './needs-you.svelte';
	import Sky from './sky.svelte';
	import Week from './week.svelte';

	const workspace = $derived(workspaceCtx.currentWorkspace);
	const workspaceId = $derived(workspace?.id ?? '');
	const commands = new PostCommands(() => {});
	let now = $state(Date.now());

	onMount(() => {
		const clock = setInterval(() => (now = Date.now()), 15_000);
		return () => clearInterval(clock);
	});

	const options = $derived(todayQueryOptions(todayQueryAPI, workspaceId));
	const todayQuery = createQuery(() => ({
		...options,
		// Something is on its way: look again until it has arrived.
		refetchInterval: (query) =>
			query.state.data?.days?.[0]?.posts?.some((post) => isGoingOut(postItem(post), Date.now()))
				? 15_000
				: 300_000
	}));
	const today = $derived(todayQuery.data);
	const accountsQuery = createQuery(() => workspaceAccountsQueryOptions(queryAPI, workspaceId));
	const accounts = $derived(accountsQuery.data ?? []);
	// The shell already keeps these two for its badges.
	const reviewQuery = createQuery(() => ({
		...publicationReviewInboxQueryOptions(publicationReviewQueryAPI, workspaceId),
		enabled: Boolean(workspace?.client_reviews_enabled) && canReviewInWorkspace(workspace)
	}));

	const firstStepsMemory = new FirstStepsMemory();
	const setupQuery = createQuery(() => {
		const setup = workspaceSetupQueryOptions(workspaceSettingsQueryAPI, workspaceId);
		return firstStepsMemory.hidden(workspaceId) ? { ...setup, enabled: false } : setup;
	});
	const showFirstSteps = $derived(
		Boolean(setupQuery.data?.visible) && commands.canEdit && !firstStepsMemory.hidden(workspaceId)
	);
	$effect(() => {
		// A first post went out: the steps are over for good.
		if (setupQuery.data?.activated) untrack(() => firstStepsMemory.hide(workspaceId));
	});

	$effect(() => {
		void workspaceId;
		untrack(() => commands.reset());
	});

	let handledInvalidation = 0;
	let refresh: Promise<void> | undefined;
	$effect(() => {
		const batch = ui.publicationInvalidations;
		if (batch.revision === 0 || batch.revision === handledInvalidation) return;
		handledInvalidation = batch.revision;
		if (publicationInvalidationForWorkspace(batch, workspaceId))
			refresh = queryClient.invalidateQueries({ queryKey: options.queryKey, exact: true });
	});

	// A new day starts at midnight in the workspace, so the old one is read again then.
	const dayEnds = $derived(Date.parse(today?.days?.[0]?.ends_at ?? ''));
	$effect(() => {
		if (now >= dayEnds && untrack(() => !todayQuery.isFetching))
			void queryClient.invalidateQueries({ queryKey: options.queryKey, exact: true });
	});

	// The steps sit above the day, so wait for them instead of pushing it down later.
	const loading = $derived(
		!workspaceId || (todayQuery.isPending && !todayQuery.isError) || setupQuery.isLoading
	);
	const everSent = $derived(
		Boolean(
			today && (today.week.sent.value || today.week.sent.previous || today.week.reached?.value)
		)
	);

	// Both scheduling commands invalidate Today. Keep the preview until that read
	// settles, but put a refused move back even if the network is down.
	async function move(publication: Publication, at: string, label: string) {
		const title =
			shortDraftTitle(publicationPreviewText(publication), 60) || m.common_untitled_post();
		let refused = false;
		await reschedulePost(
			publication,
			at,
			today?.timezone ?? commands.timeZone,
			m.calendar_rescheduled({ title, date: label }),
			(problem) => {
				refused = true;
				showToast(problem, 'error');
			}
		);
		if (refused) return;
		await tick();
		await refresh;
	}

	async function placeDraft(draft: Publication, at: string, label: string) {
		await scheduleDraftAt(draft, at, label);
		await tick();
		await refresh;
	}

	const write = (date: string, time: string) =>
		void goto(resolveAppPath(`/?date=${date}&time=${encodeURIComponent(time)}`));

	function startPost() {
		if (ui.startNewPost()) void goto(resolveAppPath('/'));
	}

	async function scheduleFirstPost() {
		if (!(await commands.planNewestDraft())) startPost();
	}
</script>

<svelte:head>
	<title>{m.common_today()} — {appBranding.profile.display_name}</title>
</svelte:head>

<div class="flex min-w-0 flex-1 flex-col" data-testid="today-page">
	<Sky {now} />
	<div class="page">
		{#if loading}
			<PageLoading layout="list" label={m.common_loading()} items={4} />
		{:else if !today}
			<InlineNotice tone="error" message={m.today_load_failed()}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => void todayQuery.refetch()}>
						{m.common_refresh()}
					</Button>
				{/snippet}
			</InlineNotice>
		{:else}
			{#if todayQuery.isError}
				<InlineNotice tone="warning" message={m.today_load_failed()} />
			{/if}
			{#if showFirstSteps && setupQuery.data}
				<div class="-mb-6">
					<FirstSteps
						setup={setupQuery.data}
						onhide={() => firstStepsMemory.hide(workspaceId)}
						onschedule={() => void scheduleFirstPost()}
					/>
				</div>
			{/if}
			{#key workspaceId}
				<DayLine
					{today}
					{workspaceId}
					{accounts}
					{commands}
					{now}
					requiresReview={workspaceCtx.settings.require_client_review}
					randomDelay={workspaceCtx.settings.random_delay_minutes}
					onmove={move}
					onplace={placeDraft}
					onwrite={write}
				/>
				{#if !showFirstSteps || everSent}
					<NeedsYou
						{workspaceId}
						{today}
						{accounts}
						reviews={reviewQuery.data?.items ?? []}
						{commands}
						canManageAccounts={commands.canEdit}
						requiresReview={workspaceCtx.settings.require_client_review}
						{now}
					/>
				{/if}
				{#if everSent}<Week week={today.week} />{/if}
				{#if commands.canEdit && !showFirstSteps}
					<IdeaCard {workspaceId} {today} onwrite={write} />
				{/if}
			{/key}
		{/if}
	</div>
</div>

<PostDialogs {commands} />

<style>
	.page {
		display: flex;
		width: 100%;
		max-width: calc(60rem + 2 * var(--theme-page-gutter));
		min-width: 0;
		flex: 1;
		flex-direction: column;
		gap: 2.75rem;
		margin-inline: auto;
		padding: 1.75rem var(--theme-page-gutter) 4rem;
	}
</style>
