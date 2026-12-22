<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { afterNavigate, goto } from '$app/navigation';
	import AutomationsNavigation from '#lib/workflows/automations-navigation.svelte';
	import Choice from '#lib/workflows/choice.svelte';
	import { describeRunError } from '#lib/workflows/readiness.ts';
	import { Badge } from '@openpost/ui/components/badge';
	import { page } from '$app/state';
	import { onDestroy, tick, untrack } from 'svelte';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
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
	import {
		workflowDraftCreation,
		deleteWorkflow,
		type Workflow,
		type Definition
	} from '#lib/workflows/api.ts';
	import {
		templates,
		commentTemplates,
		findStep,
		sourceLabel,
		runStateLabel,
		stepDisplayName
	} from '#lib/workflows/catalog.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import RepostHistory from '#lib/workflows/repost-history.svelte';
	import GraphPreview from '#lib/workflows/graph-preview.svelte';
	import CommentCampaignSetup from '#lib/workflows/comment-campaign-setup.svelte';
	import RunInspector from '#lib/workflows/run-inspector.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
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
	let deleting = $state<Workflow | null>(null),
		deleteOpen = $state(false);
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
					if (page.url.href === href)
						error = cause instanceof Error ? cause.message : m.workflows_load_failed();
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
		enabled: Boolean(
			workspaceID && ((tab === 'runs' && selectedRun) || (tab === 'templates' && replyTemplate))
		)
	}));
	const workflowsQuery = createQuery(() => ({
		...workflowsQueryOptions(workflowQueryAPI, workspaceID),
		enabled: Boolean(workspaceID && tab !== 'templates')
	}));
	const repostsQuery = createQuery(() => ({
		...repostAutomationQueryOptions(schedulingQueryAPI, workspaceID),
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
	const selectedRunQuery = createQuery(() =>
		workflowRunQueryOptions(
			workflowQueryAPI,
			workspaceID,
			tab === 'runs' && selectedRunWorkspaceID === workspaceID ? selectedRun : ''
		)
	);
	const visibleQueries = $derived(
		tab === 'workflows'
			? [workflowsQuery, repostsQuery]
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

	function failedStepName(run: NonNullable<typeof runsQuery.data>[number]) {
		const failed = (run.steps ?? []).find((step) => step.state === 'failed');
		const step = failed ? findStep(run.definition.steps ?? [], failed.step_id) : undefined;
		return step ? stepDisplayName(step) : undefined;
	}
	let runList = $state<HTMLDivElement | null>(null);
	async function returnToRuns(event: MouseEvent) {
		const action = event.currentTarget;
		const ownedFocus = document.activeElement === action;
		const origin = selectedRun;
		const originWorkspace = workspaceID;
		selectedRun = '';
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
		return workflowDraftCreation();
	});
	async function create(draft?: { name: string; definition: Definition }, templateID?: string) {
		if (createDisabled) return;
		const origin = page.url.href;
		const setup = replyTemplate;
		const current = () => !disposed && origin === page.url.href && setup === replyTemplate;
		busy = true;
		error = '';
		try {
			const workflow = await createWorkflowDraft(workspaceID, draft, templateID);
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

<svelte:head><title>{m.nav_automations()} · {appBranding.profile.display_name}</title></svelte:head>
<PageContainer title={m.nav_automations()} themeIconRole="repeat" loading={loading && !error}>
	{#snippet actions()}<Button variant="outline" disabled={createDisabled} onclick={() => create()}
			><ThemeIcon role="add" class="size-4" />{m.workflows_new()}</Button
		>{/snippet}
	{#snippet navigation()}<AutomationsNavigation active={tab} />{/snippet}
	<div class="space-y-6">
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
				<InlineNotice tone="error" {message}
					>{#snippet actions()}<Button variant="outline" size="sm" onclick={() => query.refetch()}
							>{m.common_retry()}</Button
						>{/snippet}</InlineNotice
				>
			{/if}
		{/each}
		{#if tab === 'workflows'}
			{#if workflowsQuery.data?.length || repostsQuery.data?.policies?.length}<div
					class="divide-y rounded-lg border bg-card"
				>
					{#each workflowsQuery.data ?? [] as workflow (workflow.id)}<div class="flex items-center">
							<a
								href={`/workflows/${workflow.id}`}
								class="flex min-h-24 min-w-0 flex-1 items-center gap-4 p-4 transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
								><span class="hidden w-48 shrink-0 sm:block"
									><GraphPreview definition={workflow.definition} /></span
								><span class="min-w-0 flex-1"
									><span class="block truncate font-medium">{workflow.name}</span><span
										class="mt-1 block text-sm text-muted-foreground"
										>{sourceLabel(workflow.definition.source.kind)}</span
									>{#if workflow.source_error}<span class="mt-1 block text-xs text-destructive"
											>{m.workflows_source_error()}</span
										>{:else if workflow.last_run?.state === 'failed'}<span
											class="mt-1 block text-xs text-destructive"
											>{m.workflows_last_run_failed({
												time: new Date(workflow.last_run.created_at).toLocaleString()
											})}</span
										>{/if}</span
								><Badge tone={workflow.enabled ? 'success' : 'neutral'} class="shrink-0"
									>{workflow.enabled
										? m.workflows_active()
										: workflow.published_revision
											? m.workflows_paused()
											: m.activity_status_draft()}</Badge
								><ThemeIcon role="chevron-right" class="size-4 shrink-0" /></a
							>
							{#if workspaceCtx.currentWorkspace?.role === 'admin'}<Tip
									label={workflow.enabled ? m.workflows_pause_to_delete() : ''}
								>
									{#snippet trigger(tipProps)}
										<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
										<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
										<span
											{...tipProps}
											tabindex={workflow.enabled ? 0 : undefined}
											class="me-3 inline-flex"
										>
											<Button
												variant="ghost"
												size="icon-sm"
												disabled={workflow.enabled}
												aria-label={`${m.common_delete()}: ${workflow.name}`}
												onclick={() => {
													deleting = workflow;
													deleteOpen = true;
												}}><ThemeIcon role="delete" class="size-4" /></Button
											>
										</span>
									{/snippet}
								</Tip>{/if}
						</div>{/each}
					{#each repostsQuery.data?.policies ?? [] as policy (policy.id)}
						<a
							href={`/workflows/reposts?policy=${policy.id}`}
							class="flex min-h-24 min-w-0 items-center gap-4 p-4 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
						>
							<span class="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted"
								><ThemeIcon role="repeat" class="size-5" /></span
							>

							<span class="min-w-0 flex-1">
								<span class="block truncate font-medium">{policy.name}</span><span
									class="mt-1 block text-sm text-muted-foreground">{m.repost_heading()}</span
								>
							</span>

							<Badge tone={policy.enabled ? 'success' : 'neutral'} class="shrink-0">
								{policy.enabled ? m.workflows_active() : m.workflows_paused()}
							</Badge><ThemeIcon role="chevron-right" class="size-4 shrink-0" />
						</a>
					{/each}
				</div>
			{:else if workflowsQuery.isSuccess && repostsQuery.isSuccess}<EmptyState
					themeIconRole="repeat"
					title={m.workflows_no_workflows()}
					actionLabel={m.common_start_from_a_template()}
					onAction={() => goto('/workflows?tab=templates')}
				/>{/if}
		{:else if tab === 'templates'}
			{#if replyTemplate}{#key replyTemplate}<CommentCampaignSetup
						template={replyTemplate}
						accounts={accountsQuery.data ?? []}
						{workspaceID}
						busy={createDisabled}
						onsubmit={(name, definition) => create({ name, definition })}
						onclose={() => (replyTemplate = null)}
					/>
				{/key}
			{:else}
				{@const all = templates()}
				{#each [{ id: 'publishing', label: m.notifications_group_publishing(), items: all.filter((item) => item.definition.source.kind !== 'comment_received') }, { id: 'replies', label: m.workflows_template_group_replies(), items: all.filter((item) => item.definition.source.kind === 'comment_received') }] as group (group.id)}
					<section class="space-y-3" aria-labelledby={`templates-${group.id}`}>
						<h2 id={`templates-${group.id}`} class="text-sm font-medium text-muted-foreground">
							{group.label}
						</h2>
						<div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
							{#each group.items as template (template.id)}<div
									class="flex flex-col items-start gap-4 rounded-lg border bg-card p-4"
								>
									<GraphPreview definition={template.definition} />
									<div class="min-w-0 flex-1">
										<h3 class="font-medium">{template.name}</h3>
										<p class="mt-2 text-sm leading-6 text-muted-foreground">
											{template.description}
										</p>
									</div>
									<Button
										variant="outline"
										disabled={createDisabled}
										onclick={() => {
											if (template.definition.source.kind === 'comment_received')
												replyTemplate = template;
											else
												void create(
													{ name: template.name, definition: template.definition },
													template.id
												);
										}}>{m.workflows_use_template()}</Button
									>
								</div>{/each}
						</div>
					</section>
				{/each}
				<section class="space-y-3" aria-labelledby="templates-reposts">
					<h2 id="templates-reposts" class="text-sm font-medium text-muted-foreground">
						{m.repost_heading()}
					</h2>
					<div class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
						{#each [{ id: 'repost', name: m.repost_new_rule(), description: m.workflows_repost_once_help() }, { id: 'cycle', name: m.workflows_repost_cycle(), description: m.workflows_repost_cycle_help() }, { id: 'popular', name: m.workflows_repost_popular(), description: m.repost_engagement_gates_body() }] as template (template.id)}
							<div class="flex flex-col items-start gap-4 rounded-lg border bg-card p-4">
								<div class="min-w-0 flex-1">
									<h3 class="font-medium">{template.name}</h3>
									<p class="mt-2 text-sm leading-6 text-muted-foreground">
										{template.description}
									</p>
								</div>
								<Button
									href={`/workflows/reposts?template=${template.id}`}
									variant="outline"
									disabled={workspaceCtx.currentWorkspace?.role !== 'admin'}
									>{m.workflows_use_template()}</Button
								>
							</div>
						{/each}
					</div>
				</section>
			{/if}
		{:else if selectedRun}
			<Button variant="ghost" onclick={returnToRuns}>
				<ThemeIcon role="arrow-left" class="size-4" />{m.workflows_runs()}
			</Button>

			{#if accountsQuery.data && selectedRunQuery.data}
				<RunInspector
					{workspaceID}
					runID={selectedRun}
					accounts={accountsQuery.data}
					onrun={(id) => {
						selectedRun = id;
						selectedRunWorkspaceID = workspaceID;
					}}
				/>{/if}
		{:else}
			<div class="flex flex-col gap-3 sm:flex-row sm:items-start">
				<Disclosure
					summary={m.repost_heading()}
					boxed
					bind:open={repostHistoryOpen}
					class="min-w-0 sm:flex-1"
				>
					<div class="px-4 pb-4">
						{#if repostHistoryOpen}
							<RepostHistory {workspaceID} />
						{/if}
					</div>
				</Disclosure>
				<div class="sm:w-48 sm:shrink-0">
					<Choice
						label={m.workflows_run_filter()}
						value={runFilter}
						options={[
							{ value: 'all', label: m.workflows_run_filter_all() },
							{ value: 'failed', label: m.workflows_run_filter_failed() },
							{ value: 'awaiting_approval', label: m.workflows_run_filter_review() }
						]}
						onchange={(value) => (runFilter = value as typeof runFilter)}
					/>
				</div>
			</div>
			<div
				bind:this={runList}
				role="region"
				tabindex="-1"
				aria-label={m.workflows_runs()}
				class="focus-visible:outline-2 focus-visible:outline-ring {visibleRuns.length
					? 'divide-y rounded-lg border bg-card'
					: ''}"
			>
				{#each visibleRuns as run (run.id)}<button
						id={`workflow-run-${run.id}`}
						type="button"
						class="flex w-full flex-wrap items-center justify-between gap-3 p-4 text-start hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
						onclick={() => {
							selectedRun = run.id;
							selectedRunWorkspaceID = workspaceID;
						}}
					>
						<span class="hidden w-48 shrink-0 sm:block">
							<GraphPreview definition={run.definition} {run} />
						</span><span class="min-w-0 flex-1">
							<span class="block truncate text-sm font-medium">{run.workflow_name}</span><span
								class="mt-1 block text-xs text-muted-foreground"
							>
								{new Date(run.created_at).toLocaleString()} · {run.mode === 'preview'
									? m.compose_preview()
									: run.mode === 'test'
										? m.workflows_test_node()
										: m.workflows_live()}</span
							>{#if run.state === 'failed' && run.error}<span
									class="mt-1 line-clamp-2 block text-xs text-destructive"
									>{failedStepName(run)
										? `${failedStepName(run)}: ${describeRunError(run.error).message}`
										: describeRunError(run.error).message}</span
								>{/if}</span
						><Badge tone={run.state === 'failed' ? 'destructive' : 'neutral'} class="shrink-0"
							>{runStateLabel(run.state)}</Badge
						></button
					>{/each}
			</div>
			{#if runsQuery.isSuccess && runsQuery.data.length && !visibleRuns.length}<p
					class="text-sm text-muted-foreground"
				>
					{m.workflows_no_matching_runs()}
				</p>{/if}
			{#if !runsQuery.data?.length && runsQuery.isSuccess}<EmptyState
					themeIconRole="history"
					title={m.workflows_no_runs()}
				/>{/if}
		{/if}
	</div>
</PageContainer>

<DestructiveConfirmDialog
	bind:open={deleteOpen}
	title={`${m.common_delete()}: ${deleting?.name ?? ''}`}
	description={m.workflows_delete_help()}
	onConfirm={async () => {
		if (!deleting) return { ok: false };
		await deleteWorkflow(workspaceID, deleting.id);
		return { ok: true };
	}}
/>
