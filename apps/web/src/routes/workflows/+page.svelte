<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { afterNavigate, goto } from '$app/navigation';
	import AutomationsNavigation from '#lib/workflows/automations-navigation.svelte';
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import { page } from '$app/state';
	import { onDestroy, tick, untrack } from 'svelte';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		repostAutomationQueryOptions,
		workflowsQueryOptions,
		workflowRunSummariesQueryOptions,
		workflowRunQueryOptions,
		workspaceAccountsQueryOptions
	} from '@openpost/query-catalog';
	import { workflowQueryAPI } from '#lib/query/workflows.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import Disclosure from '#lib/components/disclosure.svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { workflowDraftCreation, type Definition } from '#lib/workflows/api.ts';
	import { templates, commentTemplates } from '#lib/workflows/catalog.ts';
	import AutomationList from '#lib/workflows/automation-list.svelte';
	import RunList from '#lib/workflows/run-list.svelte';
	import TemplateSetup from '#lib/workflows/template-setup.svelte';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { crosspostSettingsQuery } from '#lib/query/crossposts.ts';
	import RepostHistory from '#lib/workflows/repost-history.svelte';
	import GraphPreview from '#lib/workflows/graph-preview.svelte';
	import CommentCampaignSetup from '#lib/workflows/comment-campaign-setup.svelte';
	import RunInspector from '#lib/workflows/run-inspector.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyPicture from '#lib/components/empty-picture.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/contracts';
	import { m } from '#lib/paraglide/messages.js';
	// An approval notification links straight to the run that is waiting, so the
	// page opens on that run instead of asking the reader to find it again. It is
	// derived rather than read once: clicking a second notification while this
	// page is already open is a same-route navigation, and a value captured at
	// mount would leave the reader on the run they first opened.
	const requestedRun = $derived(page.url.searchParams.get('run') ?? '');
	let replyTemplate = $state<{
		id: string;
		name: string;
		description: string;
		definition: Definition;
	} | null>(null);
	let handledTemplate = '';
	let setupTemplate = $state.raw<ReturnType<typeof templates>[number] | null>(null);
	const requestedWorkspaceID = $derived(page.url.searchParams.get('workspace_id') ?? '');
	let selectedRunWorkspaceID = $state('');
	const workspaceLinkHandled = $derived(page.state.workflowApprovalLink === page.url.href);
	const workspaceLinkPending = $derived(Boolean(requestedWorkspaceID && !workspaceLinkHandled));
	const workspaceID = $derived(
		workspaceLinkPending && workspaceCtx.currentWorkspace?.id !== requestedWorkspaceID
			? ''
			: (workspaceCtx.currentWorkspace?.id ?? '')
	);

	// The tab lives in the URL so Back and shared links return to the same view.
	const tab = $derived.by((): 'workflows' | 'runs' | 'templates' => {
		const value = page.url.searchParams.get('tab');
		if (value === 'runs' || page.url.searchParams.has('run')) return 'runs';
		if (value === 'templates' || page.url.searchParams.has('template')) return 'templates';
		return 'workflows';
	});
	let selectedRun = $state(''),
		runFilter = $state<'all' | 'failed' | 'awaiting_approval'>('all'),
		repostHistoryOpen = $state(false),
		busy = $state(false),
		error = $state('');
	let savedID = $state('');
	const createDisabled = $derived(
		busy || !!savedID || !workspaceID || workspaceCtx.currentWorkspace?.role === 'viewer'
	);
	let disposed = false;
	onDestroy(() => {
		disposed = true;
	});
	// A notification may point outside the currently selected workspace.
	// Select through the context owner before enabling any workspace-scoped reads.
	$effect(() => {
		const targetID = requestedWorkspaceID;
		const href = page.url.href;
		const workspaces = workspaceCtx.workspaces;
		if (!targetID || workspaceLinkHandled || workspaceCtx.loading || workspaces.length === 0)
			return;
		const target = workspaces.find((workspace) => workspace.id === targetID);
		if (!target) {
			error = m.workflows_load_failed();
			return;
		}
		untrack(() => {
			// The layout remounts this route when workspace access changes.
			// History state keeps the link handled across that remount, while a new
			// notification navigation starts with fresh page state.
			goto(page.url.href, {
				shallow: true,
				replace: true,
				state: { ...page.state, workflowApprovalLink: href }
			});

			if (workspaceCtx.currentWorkspace?.id === targetID) return;
			void workspaceCtx
				.setWorkspace(target, () => page.url.href === href)
				.then((selected) => {
					if (page.url.href === href) {
						error = selected ? '' : m.workflows_load_failed();
					}
				})
				.catch((cause) => {
					if (page.url.href === href) error = toUserMessage(cause, m.workflows_load_failed());
				});
		});
	});
	$effect(() => {
		const requested = page.url.searchParams.get('template') ?? '';
		if (!requested || handledTemplate === page.url.href) return;
		const template = commentTemplates().find((item) => item.id === requested);
		if (!template) return;
		handledTemplate = page.url.href;
		const source = template.definition.source;
		const account = page.url.searchParams.get('account_id');
		const rendition = page.url.searchParams.get('rendition_id');
		const post = page.url.searchParams.get('post_id');
		if (account) source.account_ids = [account];
		if (rendition) {
			source.rendition_ids = [rendition];
			source.post_scope = 'selected';
		} else if (post) {
			source.post_ids = [post];
			source.post_scope = 'selected';
		}
		replyTemplate = template;
	});
	// Choosing a tab is a navigation; it closes any open run unless the link names one.
	afterNavigate(({ from, to, shallow, type }) => {
		if (shallow && type === 'goto') return;
		if (from?.url.pathname === to?.url.pathname && !to?.url.searchParams.has('run'))
			selectedRun = '';
	});
	const accountsQuery = createQuery(() => ({
		...workspaceAccountsQueryOptions(queryAPI, workspaceID),
		enabled: Boolean(workspaceID)
	}));
	const workflowsQuery = createQuery(() => ({
		...workflowsQueryOptions(workflowQueryAPI, workspaceID),
		enabled: Boolean(workspaceID && tab === 'workflows')
	}));
	const repostsQuery = createQuery(() => ({
		...repostAutomationQueryOptions(schedulingQueryAPI, workspaceID),
		enabled: Boolean(workspaceID && (tab === 'workflows' || (tab === 'runs' && !selectedRun)))
	}));
	const copiesQuery = createQuery(() => ({
		...crosspostSettingsQuery(workspaceID),
		enabled: Boolean(workspaceID && tab === 'workflows')
	}));
	const runsQuery = createQuery(() => ({
		...workflowRunSummariesQueryOptions(workflowQueryAPI, workspaceID),
		enabled: Boolean(workspaceID && tab === 'runs' && !selectedRun)
	}));
	$effect(() => {
		if (!requestedRun) return;
		if (requestedWorkspaceID && workspaceLinkHandled && workspaceID !== requestedWorkspaceID) {
			selectedRun = '';
			return;
		}
		selectedRun = requestedRun;
		selectedRunWorkspaceID =
			requestedWorkspaceID || untrack(() => workspaceCtx.currentWorkspace?.id ?? '');
	});
	$effect(() => {
		if (
			!workspaceLinkPending &&
			workspaceID &&
			selectedRunWorkspaceID &&
			workspaceID !== selectedRunWorkspaceID
		) {
			selectedRun = '';
			selectedRunWorkspaceID = workspaceID;
		}
	});
	// Start the snapshot alongside accounts, before the inspector can mount.
	const inspection = $derived({ workspaceID, runID: selectedRun });
	const selectedRunQuery = createQuery(() =>
		workflowRunQueryOptions(
			workflowQueryAPI,
			workspaceID,
			tab === 'runs' && selectedRunWorkspaceID === workspaceID ? selectedRun : ''
		)
	);
	const visibleQueries = $derived(
		tab === 'workflows'
			? [workflowsQuery, repostsQuery, copiesQuery]
			: tab === 'templates'
				? replyTemplate
					? [accountsQuery]
					: []
				: selectedRun
					? [accountsQuery, ...(selectedRunQuery.data ? [] : [selectedRunQuery])]
					: [runsQuery]
	);

	const loading = $derived(
		visibleQueries.map((query) => query.isPending && !query.error).some(Boolean)
	);
	const visibleRuns = $derived(
		(runsQuery.data ?? []).filter((run) => runFilter === 'all' || run.state === runFilter)
	);

	// An open run is an address of its own: Back returns to the list and a reload keeps it.
	// Naming the workspace keeps the link right after switching to another one.
	function runHref(id: string) {
		return resolveAppPath(
			`/workflows?tab=runs&run=${encodeURIComponent(id)}&workspace_id=${encodeURIComponent(workspaceID)}`
		);
	}
	function openRun(id: string, replace = false) {
		const href = runHref(id);
		return goto(href, {
			replace,
			state: { workflowApprovalLink: new URL(href, page.url.href).href }
		});
	}
	function onRetry(origin: typeof inspection) {
		return (id: string) => {
			if (!disposed && inspection === origin && tab === 'runs' && requestedRun === origin.runID)
				void openRun(id, true);
		};
	}
	// The ones a founder sets up first lead; templates that need an API or AI criteria follow.
	const firstTemplates = ['weekly', 'github', 'rss', 'rss-schedule', 'followup', 'digest'];
	function templateOrder(id: string) {
		const index = firstTemplates.indexOf(id);
		return index < 0 ? firstTemplates.length : index;
	}
	const orderedTemplates = () =>
		templates().toSorted((a, b) => templateOrder(a.id) - templateOrder(b.id));
	let runList = $state<HTMLDivElement | null>(null);
	async function returnToRuns(event: MouseEvent) {
		const action = event.currentTarget;
		const ownedFocus = document.activeElement === action;
		const origin = selectedRun;
		const originWorkspace = workspaceID;
		await goto(resolveAppPath('/workflows?tab=runs'), { reset: false });
		await tick();
		if (!ownedFocus || !(action instanceof HTMLElement)) return;
		if (workspaceID !== originWorkspace || tab !== 'runs' || selectedRun) return;
		if (document.activeElement !== action && document.activeElement !== document.body) return;
		const card = runList?.querySelector<HTMLButtonElement>(`#workflow-run-${CSS.escape(origin)}`);
		(card ?? runList)?.focus();
	}
	const createWorkflowDraft = $derived.by(() => {
		// Leaving the setup form ends its retry lifetime.
		void tab;
		void replyTemplate;
		void setupTemplate;
		return workflowDraftCreation();
	});
	async function create(draft?: { name: string; definition: Definition }) {
		if (createDisabled) return;
		const origin = page.url.href;
		const setup = replyTemplate ?? setupTemplate;
		const current = () =>
			!disposed && origin === page.url.href && setup === (replyTemplate ?? setupTemplate);
		busy = true;
		error = '';
		try {
			const workflow = await createWorkflowDraft(workspaceID, draft);
			if (!current()) return;
			savedID = workflow.id;
			await goto(`/workflows/${savedID}`);
		} catch (cause) {
			if (current() && !savedID && !isAbortError(cause))
				error = toUserMessage(cause, m.workflows_operation_failed());
		} finally {
			busy = false;
		}
	}
</script>

{#snippet card(
	id: string,
	name: string,
	description: string,
	definition: Definition | undefined,
	onchoose: () => void,
	disabled = createDisabled,
	icon: ThemeIconRole = 'repeat'
)}
	<div
		class="relative flex flex-col gap-4 rounded-lg border bg-card p-4 transition-colors has-[button:enabled]:hover:border-ring/50 has-[button:enabled]:hover:bg-muted/40"
	>
		<!-- Without a definition it is not a workflow but has a page of its own. -->
		{#if definition}
			<GraphPreview {definition} compact />
		{:else}
			<span class="flex size-8 items-center justify-center rounded-lg border bg-muted">
				<ThemeIcon role={icon} class="size-4" />
			</span>
		{/if}
		<div class="min-w-0">
			<h3 class="font-medium">
				<button
					type="button"
					{disabled}
					aria-describedby={`template-${id}`}
					class="text-start break-words after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-ring disabled:cursor-not-allowed disabled:text-muted-foreground"
					onclick={onchoose}
				>
					{name}
				</button>
			</h3>
			<p id={`template-${id}`} class="mt-1 text-sm leading-6 text-muted-foreground">
				{description}
			</p>
		</div>
	</div>
{/snippet}

{#snippet copyCard()}
	{@render card(
		'copies',
		m.copies_title(),
		m.copies_intro(),
		undefined,
		() => void goto(resolveAppPath('/workflows/copies')),
		workspaceCtx.currentWorkspace?.role !== 'admin',
		'copy'
	)}
{/snippet}

<svelte:head>
	<title>{m.nav_automations()} · {appBranding.profile.display_name}</title>
</svelte:head>
<PageContainer title={m.nav_automations()} loading={loading && !error} headerActionLayout="inline">
	{#snippet actions()}
		<Button variant="outline" disabled={createDisabled} onclick={() => create()}>
			<ThemeIcon role="add" class="size-4" />{m.workflows_new()}
		</Button>
	{/snippet}
	{#snippet navigation()}<AutomationsNavigation active={tab} />{/snippet}
	<div class="space-y-6 [&_h2_a]:wrap-anywhere">
		{#if savedID && !busy}
			<AppToast
				message={m.workflows_saved_unpublished()}
				onDismiss={() => (savedID = '')}
				actionLabel={m.common_open_draft()}
				actionHref={`/workflows/${savedID}`}
			/>
		{/if}
		{#if error}<AppToast message={error} tone="error" onDismiss={() => (error = '')} />{/if}
		{#each visibleQueries.filter((query) => query.error) as query}
			{@const message = readQueryErrorMessage(query.error) || m.workflows_load_failed()}
			{#if query.data}
				<AppToast
					{message}
					tone="error"
					actionLabel={m.common_retry()}
					onAction={() => void query.refetch()}
				/>
			{:else}
				<InlineNotice tone="error" {message}>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={() => query.refetch()}>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}
		{/each}
		{#if tab === 'workflows'}
			{#if workflowsQuery.data?.length || repostsQuery.data?.policies?.length || copiesQuery.data?.rules?.length}
				<AutomationList
					{workspaceID}
					workflows={workflowsQuery.data ?? []}
					reposts={repostsQuery.data}
					copies={copiesQuery.data?.rules}
					accounts={accountsQuery.data ?? []}
					canManage={workspaceCtx.currentWorkspace?.role === 'admin'}
					{runHref}
				/>
			{:else if workflowsQuery.isSuccess && repostsQuery.isSuccess && copiesQuery.isSuccess}
				<EmptyState
					themeIconRole="repeat"
					title={m.workflows_no_workflows()}
					description={m.workflows_empty_body()}
				>
					{#snippet picture()}<EmptyPicture of="automations" />{/snippet}
				</EmptyState>
				<section class="space-y-3" aria-labelledby="starter-templates">
					<div class="flex items-center justify-between gap-3">
						<h2 id="starter-templates" class="text-sm font-medium">
							{m.common_start_from_a_template()}
						</h2>
						<Button
							variant="ghost"
							size="sm"
							class="-me-3"
							href={resolveAppPath('/workflows?tab=templates')}
						>
							{m.sidebar_view_all()}
						</Button>
					</div>
					<div class="grid gap-3 md:grid-cols-3">
						{@render copyCard()}
						{#each orderedTemplates().slice(0, 2) as template (template.id)}
							{@render card(
								template.id,
								template.name,
								template.description,
								template.definition,
								() => (setupTemplate = template)
							)}
						{/each}
					</div>
				</section>
			{/if}
		{:else if tab === 'templates'}
			{#if replyTemplate}
				{#key replyTemplate}
					<CommentCampaignSetup
						template={replyTemplate}
						accounts={accountsQuery.data ?? []}
						{workspaceID}
						busy={createDisabled}
						onsubmit={(name, definition) => create({ name, definition })}
						onclose={() => (replyTemplate = null)}
					/>
				{/key}
			{:else}
				{@const all = orderedTemplates()}
				{#each [{ id: 'publishing', label: m.notifications_group_publishing(), items: all.filter((item) => item.definition.source.kind !== 'comment_received') }, { id: 'replies', label: m.workflows_template_group_replies(), items: all.filter((item) => item.definition.source.kind === 'comment_received') }] as group (group.id)}
					<section class="space-y-3" aria-labelledby={`templates-${group.id}`}>
						<h2 id={`templates-${group.id}`} class="text-sm font-medium text-muted-foreground">
							{group.label}
						</h2>
						<div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
							{#if group.id === 'publishing'}{@render copyCard()}{/if}
							{#each group.items as template (template.id)}
								{@render card(
									template.id,
									template.name,
									template.description,
									template.definition,
									() => {
										if (template.definition.source.kind === 'comment_received')
											replyTemplate = template;
										else setupTemplate = template;
									}
								)}
							{/each}
						</div>
					</section>
				{/each}
				<section class="space-y-3" aria-labelledby="templates-reposts">
					<h2 id="templates-reposts" class="text-sm font-medium text-muted-foreground">
						{m.repost_heading()}
					</h2>
					<div class="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
						{#each [{ id: 'repost', name: m.repost_new_rule(), description: m.workflows_repost_once_help() }, { id: 'cycle', name: m.workflows_repost_cycle(), description: m.workflows_repost_cycle_help() }, { id: 'popular', name: m.workflows_repost_popular(), description: m.repost_engagement_gates_body() }] as template (template.id)}
							{@render card(
								template.id,
								template.name,
								template.description,
								undefined,
								() => void goto(resolveAppPath(`/workflows/reposts?template=${template.id}`)),
								workspaceCtx.currentWorkspace?.role !== 'admin'
							)}
						{/each}
					</div>
				</section>
			{/if}
		{:else if selectedRun}
			<Button variant="ghost" onclick={returnToRuns}>
				<ThemeIcon role="arrow-left" class="size-4" />{m.workflows_runs()}
			</Button>

			{#if accountsQuery.data && selectedRunQuery.data?.id === selectedRun}
				{#key inspection}
					<RunInspector
						linked
						{workspaceID}
						runID={selectedRun}
						accounts={accountsQuery.data}
						onrun={onRetry(inspection)}
					/>
				{/key}
			{/if}
		{:else}
			{#if runsQuery.data?.length}
				<SegmentedControl
					label={m.workflows_run_filter()}
					value={runFilter}
					options={[
						{ value: 'all', label: m.workflows_run_filter_all() },
						{ value: 'failed', label: m.workflows_run_filter_failed() },
						{ value: 'awaiting_approval', label: m.workflows_run_filter_review() }
					]}
					onchange={(value) => (runFilter = value)}
				/>
			{/if}
			<div
				bind:this={runList}
				role="region"
				tabindex="-1"
				aria-label={m.workflows_runs()}
				class="focus-visible:outline-2 focus-visible:outline-ring"
			>
				<RunList
					{workspaceID}
					runs={visibleRuns}
					accounts={accountsQuery.data ?? []}
					onopen={(id) => void openRun(id)}
				/>
			</div>
			{#if runsQuery.isSuccess && runsQuery.data.length && !visibleRuns.length}
				<p class="text-sm text-muted-foreground">
					{m.workflows_no_matching_runs()}
				</p>
			{/if}
			{#if !runsQuery.data?.length && runsQuery.isSuccess}
				<EmptyState themeIconRole="history" title={m.workflows_no_runs()} />
			{/if}
			{#if repostsQuery.data?.policies?.length || repostsQuery.data?.executions?.length}
				<Disclosure summary={m.repost_heading()} bind:open={repostHistoryOpen}>
					{#if repostHistoryOpen}<RepostHistory {workspaceID} />{/if}
				</Disclosure>
			{/if}
		{/if}
	</div>
</PageContainer>

{#if setupTemplate}
	{#key setupTemplate}
		<TemplateSetup
			template={setupTemplate}
			accounts={accountsQuery.data ?? []}
			busy={createDisabled}
			oncreate={(name, definition) => void create({ name, definition })}
			onclose={() => (setupTemplate = null)}
		/>
	{/key}
{/if}
