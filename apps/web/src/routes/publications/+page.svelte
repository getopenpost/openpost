<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { createInfiniteQuery, createQueries, createQuery } from '@tanstack/svelte-query';
	import {
		activityPublicationsInfiniteQueryOptions,
		activityPublicationsQueryOptions,
		workspaceAccountsQueryOptions,
		workspaceSetupQueryOptions,
		type ActivityPublicationBucket
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Tabs, TabsContent, TabsList, TabsTrigger } from '@openpost/ui/components/tabs';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { isConfinedApprover } from '#lib/app-navigation.ts';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ListSearch from '#lib/components/list-search.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import PublicationViewSwitch from '#lib/components/publication-view-switch.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { queryAPI } from '#lib/query/api.ts';
	import { workspaceSettingsQueryAPI } from '#lib/query/workspace-settings.ts';
	import { isPublicationListTab, publicationView } from '#lib/stores/publication-view.svelte.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { DraftSelection } from './draft-selection.svelte.ts';
	import EmptyPicture from '#lib/components/empty-picture.svelte';
	import FirstSteps from './first-steps.svelte';
	import { FirstStepsMemory } from './first-steps.svelte.ts';
	import FailedJobs from './failed-jobs.svelte';
	import { GoingOut } from './going-out.svelte.ts';
	import { PostCommands } from './post-commands.svelte.ts';
	import PostDialogs from './post-dialogs.svelte';
	import PostGrid from './post-grid.svelte';
	import { postBucket, postItem, type PostItem } from './post-item.ts';
	import { focusedPost, focusPost, handlePostKey } from './post-keys.ts';
	import PostsDrafts from './posts-drafts.svelte';
	import PostsFailed from './posts-failed.svelte';
	import PostsGoingOut from './posts-going-out.svelte';
	import PostsPublished from './posts-published.svelte';
	import PostsScheduled from './posts-scheduled.svelte';
	import { postMoment } from './post-timeline.ts';
	import SelectionBar from './selection-bar.svelte';

	type ActivityTab = 'scheduled' | 'published' | 'failed' | 'drafts';

	const PAGE_SIZE = 40;
	// In the order Posts looks for something to open on.
	const listTabs = ['scheduled', 'drafts', 'failed', 'published'] as const;
	const bucketForTab = (tab: ActivityTab): ActivityPublicationBucket =>
		tab === 'drafts' ? 'draft' : tab;

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const view = $derived(page.url.searchParams.get('view') === 'grid' ? 'grid' : 'list');
	const requestedTab = page.url.searchParams.get('tab');
	const requestedTabIsExplicit = $derived(isPublicationListTab(page.url.searchParams.get('tab')));
	let activeTab = $state<ActivityTab>(
		isPublicationListTab(requestedTab) ? requestedTab : publicationView.listTab
	);
	// Someone who picked a tab during this visit stays on it, even when it is empty.
	let tabChosen = $state(false);
	let landingTab = $state<ActivityTab>();
	let searchQuery = $state('');
	let now = $state(Date.now());
	let listRoot = $state<HTMLElement>();

	const activeBucket = $derived(bucketForTab(activeTab));
	const searchTerm = $derived(searchQuery.trim());
	const selection = new DraftSelection();
	const commands = new PostCommands((post) => goingOut.follow(post));

	onMount(() => {
		const clock = setInterval(() => (now = Date.now()), 15_000);
		return () => clearInterval(clock);
	});

	$effect(() => {
		if (page.route.id !== '/publications') return;
		const tab = page.url.searchParams.get('tab');
		if (!isPublicationListTab(tab)) {
			activeTab = landingTab ?? untrack(() => publicationView.listTab);
			return;
		}
		activeTab = tab;
		publicationView.rememberListTab(tab);
	});

	$effect(() => {
		void [workspaceId, activeTab];
		untrack(() => {
			selection.clear();
			commands.reset();
		});
	});

	$effect(() => {
		void workspaceId;
		untrack(() => {
			tabChosen = false;
			landingTab = undefined;
		});
	});

	function selectTab(value: string) {
		if (!isPublicationListTab(value)) return;
		tabChosen = true;
		landingTab = undefined;
		activeTab = value;
		publicationView.rememberListTab(value);
		if (page.route.id !== '/publications') return;
		const url = new URL(page.url.href);
		if (value === 'scheduled') url.searchParams.delete('tab');
		else url.searchParams.set('tab', value);
		void goto(url, { replace: true, reset: false });
	}

	const postsQuery = createInfiniteQuery(() =>
		activityPublicationsInfiniteQueryOptions(queryAPI, workspaceId, activeBucket, {
			limit: PAGE_SIZE,
			search: searchTerm
		})
	);
	const countQueries = createQueries(() => ({
		queries: listTabs.map((tab) =>
			activityPublicationsQueryOptions(queryAPI, workspaceId, bucketForTab(tab), { limit: 1 })
		)
	}));
	const countFor = (tab: (typeof listTabs)[number]) =>
		countQueries[listTabs.indexOf(tab)]?.data?.total;
	const tabCounts = $derived({
		scheduled: countFor('scheduled'),
		published: countFor('published'),
		failed: countFor('failed'),
		drafts: countFor('drafts')
	});
	// A confined client cannot read the workspace's connected accounts.
	const accountsQuery = createQuery(() => {
		const options = workspaceAccountsQueryOptions(queryAPI, workspaceId);
		return isConfinedApprover(workspaceCtx.currentWorkspace)
			? { ...options, enabled: false }
			: options;
	});
	const accounts = $derived(accountsQuery.data ?? []);

	const firstStepsMemory = new FirstStepsMemory();
	const setupQuery = createQuery(() => {
		const options = workspaceSetupQueryOptions(workspaceSettingsQueryAPI, workspaceId);
		return firstStepsMemory.hidden(workspaceId) ? { ...options, enabled: false } : options;
	});
	const showFirstSteps = $derived(
		Boolean(setupQuery.data?.visible) && commands.canEdit && !firstStepsMemory.hidden(workspaceId)
	);
	$effect(() => {
		// A first post went out: the steps are over for good.
		if (setupQuery.data?.activated) untrack(() => firstStepsMemory.hide(workspaceId));
	});

	// Posts opens on the remembered tab. When that one is empty it opens on the first tab with
	// posts instead, so new work never looks lost. This is decided once per visit: the open
	// tab never changes under someone because its last post moved on.
	$effect(() => {
		if (landingTab || tabChosen || requestedTabIsExplicit || !workspaceId) return;
		const remembered = untrack(() => publicationView.listTab);
		if (tabCounts[remembered] === 0 && countQueries.some((query) => query.isPending)) return;
		if (tabCounts[remembered] === undefined && !countQueries.some((query) => query.isError)) return;
		landingTab = tabCounts[remembered]
			? remembered
			: (listTabs.find((tab) => tabCounts[tab]) ?? remembered);
	});
	const landing = $derived(
		Boolean(workspaceId) && !landingTab && !tabChosen && !requestedTabIsExplicit
	);

	const loaded = $derived.by(() => {
		const posts = new Map<string, PostItem>();
		for (const { items } of postsQuery.data?.pages ?? []) {
			for (const publication of items) {
				if (postBucket(publication) === activeBucket) {
					posts.set(publication.id, postItem(publication));
				}
			}
		}
		return [...posts.values()];
	});
	const goingOut = new GoingOut(
		() => workspaceId,
		() => (activeBucket === 'scheduled' ? loaded : []),
		() => now
	);
	/** Posts on their way have their own place above the days. */
	const showGoingOut = $derived(
		!searchTerm &&
			goingOut.posts.length > 0 &&
			(activeTab === 'scheduled' || activeTab === 'failed')
	);
	const posts = $derived(showGoingOut ? loaded.filter((post) => !goingOut.has(post.id)) : loaded);
	// Nothing written yet: the tabs and search have nothing behind them. Counts can trail the
	// list, so a post that is already here always wins.
	const noPosts = $derived(
		loaded.length === 0 && Object.values(tabCounts).every((count) => count === 0)
	);
	const gridPosts = $derived(
		activeTab === 'scheduled'
			? posts.toSorted((a, b) => Date.parse(postMoment(a)) - Date.parse(postMoment(b)))
			: posts.toSorted((a, b) => Date.parse(postMoment(b)) - Date.parse(postMoment(a)))
	);
	const total = $derived(postsQuery.data?.pages[0]?.total ?? 0);
	/** The server lists the queue in the order it goes out, so it is known up to the last post here. */
	const knownUntil = $derived.by(() => {
		if (searchTerm) return -Infinity;
		const last = postsQuery.hasNextPage ? postsQuery.data?.pages.at(-1)?.items.at(-1) : undefined;
		return last ? Date.parse(last.scheduled_at ?? '') || -Infinity : Infinity;
	});

	// The steps sit above the list, so wait for them instead of pushing the posts down later.
	const initialLoading = $derived(landing || postsQuery.isPending || setupQuery.isLoading);
	const problem = $derived(
		postsQuery.isError
			? m.activity_failed_posts()
			: accountsQuery.isError
				? m.activity_failed_accounts()
				: ''
	);
	// Queries pause instead of failing when the device is offline, so say what is being waited for.
	const offline = $derived(postsQuery.isPending && postsQuery.fetchStatus === 'paused');
	const emptyTitle = $derived(
		{
			scheduled: m.activity_empty_scheduled_title,
			published: m.activity_empty_published_title,
			failed: m.activity_empty_failed_title,
			drafts: m.activity_empty_drafts_title
		}[activeTab]()
	);

	function startPost() {
		if (ui.startNewPost()) void goto(resolve('/'));
	}

	async function scheduleFirstPost() {
		if (!(await commands.planNewestDraft())) startPost();
	}

	function refresh() {
		void postsQuery.refetch();
		void accountsQuery.refetch();
	}

	async function keepFocus(id: string) {
		await tick();
		if (id && listRoot) focusPost(listRoot, id);
	}

	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape' && selection.active && !event.defaultPrevented) {
			const target = event.target instanceof Element ? event.target : null;
			if (target?.closest('[role="dialog"], [role="menu"], input:not([type="checkbox"])')) return;
			const id = focusedPost();
			selection.clear();
			void keepFocus(id);
			return;
		}
		if (!listRoot) return;
		const id = handlePostKey(event, listRoot);
		if (!id || activeTab !== 'drafts' || !commands.canEdit) return;
		selection.toggle(id);
		void keepFocus(id);
	}
</script>

<svelte:head>
	<title>{m.common_posts()} — {appBranding.profile.display_name}</title>
</svelte:head>
<svelte:window {onkeydown} />

{#snippet navigation()}
	<TabsList class="no-scrollbar">
		{@render listTab('scheduled', m.activity_tab_scheduled())}
		{@render listTab('published', m.activity_tab_published())}
		{@render listTab('failed', m.activity_tab_failed())}
		{@render listTab('drafts', m.common_drafts())}
	</TabsList>
{/snippet}
{#snippet tools()}
	<ListSearch
		bind:value={searchQuery}
		label={m.common_search_posts()}
		onclear={() => (searchQuery = '')}
		clearLabel={m.posts_clear_search()}
		class="min-w-0 flex-1 sm:w-56"
	/>
{/snippet}
{#snippet firstSteps()}
	{#if setupQuery.data}
		<FirstSteps
			setup={setupQuery.data}
			onhide={() => firstStepsMemory.hide(workspaceId)}
			onschedule={() => void scheduleFirstPost()}
		/>
	{/if}
{/snippet}

{#snippet listTab(value: ActivityTab, label: string)}
	{@const count = tabCounts[value]}
	<TabsTrigger {value} aria-label={label}>
		{label}
		{#if count && value !== 'published'}
			<span class="font-normal text-muted-foreground tabular-nums" aria-hidden="true">{count}</span>
		{/if}
	</TabsTrigger>
{/snippet}

{#snippet list()}
	{#if showGoingOut}
		<PostsGoingOut posts={goingOut.posts} {accounts} {commands} {now} />
	{/if}
	{#if posts.length === 0}
		{#if !showGoingOut}
			<EmptyState
				themeIconRole="publications"
				title={searchTerm ? m.engagement_no_posts_found() : emptyTitle}
				actionLabel={searchTerm || activeTab === 'failed' || !commands.canEdit
					? undefined
					: m.common_new_post()}
				onAction={startPost}
				variant="muted"
			/>
		{/if}
	{:else if view === 'grid'}
		<PostGrid posts={gridPosts} {accounts} {commands} {selection} {now} />
	{:else}
		<div data-testid="publication-list">
			{#if activeTab === 'scheduled'}
				<PostsScheduled {posts} {accounts} {commands} {now} {knownUntil} goingOut={showGoingOut} />
			{:else if activeTab === 'published'}
				<PostsPublished {posts} {accounts} {commands} {now} />
			{:else if activeTab === 'failed'}
				<PostsFailed {posts} {accounts} {commands} {now} />
			{:else}
				<PostsDrafts {posts} {accounts} {commands} {selection} {now} />
			{/if}
		</div>
	{/if}
{/snippet}

<Tabs value={activeTab} onValueChange={selectTab} class="min-w-0 flex-1">
	<PageContainer
		title={m.common_posts()}
		navigation={noPosts ? undefined : navigation}
		tools={noPosts ? undefined : tools}
		headerActionLayout="inline"
		loading={initialLoading && !problem}
		loadingLayout={view === 'grid' ? 'grid' : 'list'}
		loadingMessage={offline ? m.app_offline_title() : m.common_loading()}
	>
		{#snippet views()}<PublicationViewSwitch {view} />{/snippet}
		{#snippet actions()}
			{#if noPosts}
				<!-- Nothing to plan or select yet. -->
			{:else if activeTab === 'scheduled' && workspaceCtx.currentWorkspace?.role === 'admin'}
				<Button
					variant="ghost"
					size="sm"
					class="gap-1.5"
					href={resolve('settings') + '?tab=schedule#posting-schedule'}
				>
					<ThemeIcon role="time" class="size-4" /><span class="max-sm:sr-only"
						>{m.settings_posting_schedule()}</span
					>
				</Button>
			{:else if activeTab === 'drafts' && commands.canEdit && loaded.length > 0 && !selection.active}
				<Button variant="ghost" size="sm" class="gap-1.5" onclick={() => (selection.active = true)}>
					<ThemeIcon role="check" class="size-4" /><span class="max-sm:sr-only"
						>{m.batch_select()}</span
					>
				</Button>
			{/if}
		{/snippet}

		{#if problem}
			<InlineNotice tone={postsQuery.data ? 'warning' : 'error'} message={problem}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={refresh}>{m.common_refresh()}</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if postsQuery.data && noPosts}
			<div class="mx-auto max-w-2xl">
				<EmptyState
					themeIconRole="publications"
					title={m.posts_empty_title()}
					description={m.posts_empty_body()}
					actionLabel={commands.canEdit && !showFirstSteps ? m.common_new_post() : undefined}
					onAction={startPost}
				>
					{#snippet picture()}<EmptyPicture of="posts" />{/snippet}
				</EmptyState>
				{#if showFirstSteps}{@render firstSteps()}{/if}
			</div>
			{#if activeTab === 'failed'}<FailedJobs {workspaceId} />{/if}
		{:else if postsQuery.data}
			{#if showFirstSteps && !searchTerm}{@render firstSteps()}{/if}
			{#if searchTerm && posts.length > 0}
				<p role="status" class="mb-1 text-xs text-muted-foreground">
					{m.posts_results_count({ shown: posts.length, total })}
				</p>
			{/if}
			<div bind:this={listRoot}>
				<TabsContent value={activeTab}>{@render list()}</TabsContent>
			</div>
			{#if postsQuery.hasNextPage}
				<div class="mt-4 flex items-center justify-between gap-3 border-t pt-4">
					<span class="text-xs text-muted-foreground tabular-nums" aria-live="polite">
						{m.posts_results_count({ shown: loaded.length, total })}
					</span>
					<Button
						variant="outline"
						size="sm"
						disabled={postsQuery.isFetching}
						onclick={() => void postsQuery.fetchNextPage()}>{m.common_load_more()}</Button
					>
				</div>
			{/if}
			{#if activeTab === 'failed'}<FailedJobs {workspaceId} />{/if}
			{#if selection.active}
				<SelectionBar {selection} posts={loaded} {workspaceId} />
			{/if}
		{/if}
	</PageContainer>
</Tabs>

<PostDialogs {commands} />
