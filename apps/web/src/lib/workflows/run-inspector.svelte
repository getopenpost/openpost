<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { z } from 'zod';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		workflowRunQueryOptions,
		publicationDetailQueryOptions,
		openPostQueryKeys
	} from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workflowQueryAPI } from '#lib/query/workflows.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { queryAPI } from '#lib/query/api.ts';
	import { approveRun, cancelRun, retryRun, type Step } from './api';
	import { describeRunError } from './readiness';
	import DataView from './data-view.svelte';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { runStateLabel, stepDisplayName } from './catalog';
	import { Button } from '#lib/components/ui/button/index.ts';
	import ApprovalContent from './approval-content.svelte';
	import EngagementAutomation from '#lib/components/engagement-automation.svelte';
	import { engagementDetailQueryOptions } from '@openpost/query-catalog';
	import { inboxQueryAPI } from '#lib/query/inbox.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	let {
		workspaceID,
		runID,
		accounts,
		onrun
	}: {
		workspaceID: string;
		runID: string;
		accounts: SocialAccount[];
		/** Opens a run this inspector started by retrying. */
		onrun?: (id: string) => void;
	} = $props();
	const terminalRunStates: ReadonlySet<string> = new Set(['succeeded', 'failed', 'cancelled']);
	const isTerminalRunState = (state: string) => terminalRunStates.has(state);
	const usageSchema = z.object({ total_tokens: z.number(), cost_usd: z.number().nullish() });
	const canAdmin = $derived(workspaceCtx.currentWorkspace?.role === 'admin');
	const canApprove = $derived(workspaceCtx.currentWorkspace?.can_approve ?? false);
	const canEdit = $derived(['admin', 'editor'].includes(workspaceCtx.currentWorkspace?.role ?? ''));
	const runQuery = createQuery(() => ({
		...workflowRunQueryOptions(workflowQueryAPI, workspaceID, runID),
		refetchInterval: (query) =>
			query.state.data && isTerminalRunState(query.state.data.state) ? false : 3000
	}));
	const run = $derived(runQuery.data);
	let refreshedRun = '';
	$effect(() => {
		if (
			!run ||
			run.mode !== 'live' ||
			run.workspace_id !== workspaceID ||
			workspaceCtx.currentWorkspace?.id !== workspaceID
		)
			return;
		const version = `${run.id}:${run.revision}`;
		if (version === refreshedRun) return;
		refreshedRun = version;
		untrack(() => {
			void queryClient.invalidateQueries({
				queryKey: openPostQueryKeys.publications.all(workspaceID),
				refetchType: 'none'
			});
			ui.invalidatePublications({ workspaceId: workspaceID });
		});
	});
	const approval = $derived(
		run?.steps?.find((step) => step.step_id === run.current_step_id && step.kind === 'approval')
	);
	const commentID = $derived(
		run?.definition.source.kind === 'comment_received' ? String(run.source.engagement_id ?? '') : ''
	);
	const comment = createQuery(() => ({
		...engagementDetailQueryOptions(inboxQueryAPI, workspaceID, commentID),
		enabled: Boolean(commentID)
	}));
	const publicationID = $derived(
		run?.state === 'awaiting_approval' ? String(approval?.inputs?.publication_id ?? '') : ''
	);
	const publicationQuery = createQuery(() =>
		publicationDetailQueryOptions(queryAPI, workspaceID, publicationID, 'live')
	);
	let busy = $state(false),
		refreshing = $state(false),
		error = $state('');
	async function refreshPost() {
		const selectedRun = runID,
			selectedPost = publicationID,
			selectedWorkspace = workspaceID;
		if (!selectedPost || workspaceCtx.currentWorkspace?.id !== selectedWorkspace) return;
		refreshing = true;
		try {
			const result = await publicationQuery.refetch();
			if (
				runID !== selectedRun ||
				publicationID !== selectedPost ||
				workspaceID !== selectedWorkspace ||
				workspaceCtx.currentWorkspace?.id !== selectedWorkspace
			)
				return;
			error = result.error ? String(result.error) : '';
		} finally {
			refreshing = false;
		}
	}
	const finished = $derived(Boolean(run && isTerminalRunState(run.state)));
	// Comment replies hold one claim per comment, so only their original run may answer it.
	const retryable = $derived(
		Boolean(
			run &&
			finished &&
			run.mode !== 'test' &&
			run.definition.source.kind !== 'comment_received' &&
			!hasCommentAction(run.definition.steps ?? []) &&
			(run.mode === 'preview' ? canEdit : canAdmin)
		)
	);
	const runError = $derived(run?.error ? describeRunError(run.error) : undefined);
	function hasCommentAction(steps: Step[] | null | undefined): boolean {
		return (steps ?? []).some(
			(step) =>
				['comment_reply', 'private_comment_reply', 'comment_handoff'].includes(step.kind) ||
				hasCommentAction(step.then) ||
				hasCommentAction(step.else)
		);
	}
	async function act(action: 'approve' | 'cancel' | 'failed_step' | 'start') {
		if (!run) return;
		busy = true;
		error = '';
		try {
			if (action === 'approve' && publicationQuery.data)
				await approveRun(workspaceID, run, publicationQuery.data.revision);
			else if (action === 'cancel') await cancelRun(workspaceID, run);
			else if (action === 'failed_step' || action === 'start') {
				const next = await retryRun(workspaceID, run, action);
				onrun?.(next.id);
			}
		} catch (cause) {
			error =
				cause instanceof Error
					? describeRunError(cause.message).message
					: m.workflows_operation_failed();
		} finally {
			busy = false;
		}
	}
</script>

<div class="space-y-4" aria-live="polite">
	{#if error || runQuery.error}<InlineNotice
			tone="error"
			message={error || readQueryErrorMessage(runQuery.error) || m.workflows_load_failed()}
			>{#snippet actions()}{#if runQuery.error}<Button
						variant="outline"
						size="sm"
						onclick={() => runQuery.refetch()}>{m.common_retry()}</Button
					>{/if}{/snippet}</InlineNotice
		>{/if}
	{#if runQuery.isPending && !runQuery.error}<PageLoading
			layout="list"
			items={3}
			label={m.common_loading()}
		/>{/if}
	{#if run}
		<div class="flex flex-wrap items-center justify-between gap-3">
			<div>
				<p class="font-medium">{runStateLabel(run.state)}</p>
				<p class="mt-1 text-xs text-muted-foreground">
					{[
						m.workflows_run_revision({ revision: run.workflow_revision }),
						run.mode === 'preview'
							? m.compose_preview()
							: run.mode === 'test'
								? m.workflows_test_node()
								: m.workflows_live()
					]
						.filter(Boolean)
						.join(' · ')}
				</p>
			</div>
			<div class="flex flex-wrap gap-2">
				{#if ['queued', 'running', 'waiting', 'awaiting_approval'].includes(run.state)}<Button
						variant="outline"
						disabled={!canAdmin || busy}
						onclick={() => act('cancel')}>{m.workflows_cancel_run()}</Button
					>{/if}
				{#if retryable && run.state === 'failed'}<Tip label={m.workflows_retry_failed_help()}>
						{#snippet trigger(tipProps)}
							<Button
								{...tipProps}
								variant="outline"
								disabled={busy}
								onclick={() => act('failed_step')}
								><ThemeIcon role="refresh" class="size-4" />{m.workflows_retry_failed()}</Button
							>
						{/snippet}
					</Tip>{/if}
				{#if retryable}<Tip label={m.workflows_run_again_help()}>
						{#snippet trigger(tipProps)}
							<Button {...tipProps} variant="ghost" disabled={busy} onclick={() => act('start')}
								>{m.workflows_run_again()}</Button
							>
						{/snippet}
					</Tip>{/if}
			</div>
		</div>
		{#if run.mode === 'preview'}<InlineNotice
				tone="info"
				message={m.workflows_run_preview_notice()}
			/>{/if}
		{#if run.state === 'cancelled' && run.steps?.length}<InlineNotice
				tone="info"
				message={m.workflows_cancelled_history_notice()}
			/>{/if}
		{#if runError?.fix}<InlineNotice tone="error" message={runError.message}
				>{#snippet actions()}<Button
						size="sm"
						variant="outline"
						href={runError.fix?.href}
						target={runError.fix?.external ? '_blank' : undefined}
						rel={runError.fix?.external ? 'noopener noreferrer' : undefined}
						>{runError.fix?.label}</Button
					>{/snippet}</InlineNotice
			>{:else if runError}<InlineNotice tone="error" message={runError.message} />{/if}
		{#if run.wake_at}<p class="text-sm text-muted-foreground">
				{m.common_waiting()}: {new Date(run.wake_at).toLocaleString()}
			</p>{/if}
		{#if comment.data}<EngagementAutomation item={comment.data.item} />{/if}
		{#if publicationID}
			<section class="space-y-3 rounded-lg border bg-card p-4">
				<h3 class="text-sm font-medium">{m.workflows_approval()}</h3>
				{#if publicationQuery.error}<InlineNotice
						tone="error"
						message={readQueryErrorMessage(publicationQuery.error) || m.workflows_load_failed()}
					/>{/if}
				{#if publicationQuery.data}
					<p class="text-xs text-muted-foreground">
						{m.workflows_post_revision_label({ revision: publicationQuery.data.revision })}
					</p>
					<ApprovalContent publication={publicationQuery.data} {accounts} />
					<div class="flex flex-wrap gap-2">
						<Button variant="outline" disabled={busy || refreshing} onclick={refreshPost}
							>{m.common_refresh()}</Button
						>
						<Button variant="outline" href={`/publications/${publicationID}`}
							>{m.workflows_edit()}</Button
						><Button
							disabled={!canApprove ||
								busy ||
								refreshing ||
								publicationQuery.data.status !== 'draft'}
							onclick={() => act('approve')}>{m.workflows_approve()}</Button
						>
					</div>
				{/if}
			</section>
		{/if}
		{#each run.steps ?? [] as step (step.step_id)}
			{@const usage = usageSchema.safeParse(step.output?.usage)}
			{@const postID =
				run.mode === 'live'
					? z
							.string()
							.catch('')
							.parse(
								step.kind === 'schedule'
									? step.inputs?.publication_id
									: step.kind === 'create_draft' || step.kind === 'build_draft'
										? step.output?.id
										: undefined
							)
					: ''}
			<Disclosure
				summary={stepDisplayName(step)}
				boxed
				class="bg-card"
				summaryClass="px-3 py-2"
				open={step.state === 'failed' || step.state === 'awaiting_approval'}
			>
				{#snippet summaryEnd()}
					<span
						class="inline-flex items-center gap-1 text-xs font-normal {step.state === 'failed'
							? 'text-destructive'
							: 'text-muted-foreground'}"
						>{#if step.state === 'failed'}<ProtectedIcon
								icon="warning"
								class="size-3.5"
							/>{:else if step.state === 'succeeded'}<ThemeIcon
								role="check"
								class="size-3.5 text-success-foreground"
							/>{/if}{runStateLabel(step.state)}</span
					>
				{/snippet}
				<div class="px-3 pb-3">
					{#if usage.success}<p class="mt-2 text-xs text-muted-foreground">
							{m.workflows_usage_tokens({
								count: usage.data.total_tokens
							})}{#if usage.data.cost_usd != null}
								· {m.workflows_usage_cost({ amount: usage.data.cost_usd.toFixed(6) })}{/if}
						</p>{/if}
					{#if step.error && step.error !== run.error}<p class="mt-3 text-sm text-destructive">
							{describeRunError(step.error).message}
						</p>{/if}
					{#if postID}<Button
							class="mt-3"
							size="sm"
							variant="outline"
							href={`/publications/${encodeURIComponent(postID)}`}>{m.workflows_edit()}</Button
						>{/if}
					<div class="mt-3 grid gap-3 lg:grid-cols-2">
						{#each [{ label: m.workflows_inputs(), data: step.inputs }, { label: m.workflows_outputs(), data: step.output }] as item (item.label)}<div
								class="h-72 overflow-hidden rounded-md border bg-muted/20"
							>
								<DataView
									label={item.label}
									value={Object.keys(item.data ?? {}).length ? item.data : undefined}
								/>
							</div>{/each}
					</div>
				</div>
			</Disclosure>
		{/each}
		{#if !run.steps?.length}<p class="text-sm text-muted-foreground">
				{m.workflows_no_step_data()}
			</p>{/if}
	{/if}
</div>
