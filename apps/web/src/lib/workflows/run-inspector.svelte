<script lang="ts">
	import { z } from 'zod';
	import type { SocialAccount } from '#lib/api/client.ts';
	import { untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		workflowQueryOptions,
		workflowRunQueryOptions,
		openPostQueryKeys
	} from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { workflowQueryAPI } from '#lib/query/workflows.ts';
	import { readQueryErrorMessage } from '#lib/query/error-message.ts';
	import { cancelRun, retryRun, startRun } from './api';
	import type { Run } from './api';
	import { correctableText, failedOnBadInput, jsonProblem } from './run-correction';
	import { canRetryRun, runFinished } from './run-facts';
	import NodeIcon from './node-icon.svelte';
	import RunMark from './run-mark.svelte';
	import RunApproval from './run-approval.svelte';
	import {
		formatClockTime,
		formatFullTimestamp,
		formatRelativeTime,
		formatDateTime
	} from '#lib/relative-time.ts';
	import { describeRunError } from './readiness';
	import DataView from './data-view.svelte';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import RouterResult from './router-result.svelte';
	import { locateStep } from './operations';
	import { actions, findStep, runModeLabel, runStateLabel, stepDisplayName } from './catalog';
	import { Label } from '@openpost/ui/components/label';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Button } from '@openpost/ui/components/button';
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
		linked = false,
		onrun
	}: {
		workspaceID: string;
		runID: string;
		accounts: SocialAccount[];
		/** Links the title to the workflow, where the run is shown away from it. */
		linked?: boolean;
		/** Opens a run this inspector started by retrying. */
		onrun?: (id: string) => void;
	} = $props();
	const usageSchema = z.object({ total_tokens: z.number(), cost_usd: z.number().nullish() });
	const canAdmin = $derived(workspaceCtx.currentWorkspace?.role === 'admin');
	const runQuery = createQuery(() => ({
		...workflowRunQueryOptions(workflowQueryAPI, workspaceID, runID),
		refetchInterval: (query) =>
			query.state.data && runFinished(query.state.data.state) ? false : 3000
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
	let busy = $state(false),
		error = $state('');
	const retryable = $derived(Boolean(run && canRetryRun(run, workspaceCtx.currentWorkspace?.role)));
	// A stopped run leaves the steps after it untouched. Say so instead of ending the list early.
	const unreached = $derived.by(() => {
		const last = run?.steps?.at(-1);
		const stopped =
			last?.state === 'skipped' ||
			['failed', 'awaiting_approval', 'waiting', 'cancelled'].includes(run?.state ?? '');
		const here = run && last && stopped && locateStep(run.definition.steps, last.step_id);
		return here ? here.siblings.slice(here.index + 1) : [];
	});
	const badInput = $derived(Boolean(run && failedOnBadInput(run)));
	const startedWith = $derived(run && retryable ? correctableText(run) : undefined);
	let correction = $state.raw({ run: '', text: '', problem: '' });
	const corrected = $derived(correction.run === run?.id ? correction.text : (startedWith ?? ''));
	const problem = $derived(correction.run === run?.id ? correction.problem : '');
	const failedStep = $derived(run?.steps?.find((step) => step.state === 'failed'));
	const runError = $derived.by(() => {
		if (!run?.error) return undefined;
		if (startedWith !== undefined) return { message: jsonProblem(startedWith) };
		if (badInput && retryable) return { message: m.workflows_error_json_source() };
		const described = describeRunError(run.error);
		if (described.fix || badInput || !retryable || !failedStep) return described;
		const next = m.workflows_error_retry({ step: stepDisplayName(failedStep) });
		return { message: `${described.message} ${next}` };
	});
	async function runCorrected() {
		if (!run) return;
		const text = corrected;
		const problem = jsonProblem(text);
		correction = { run: run.id, text, problem };
		if (problem) {
			document.getElementById('workflow-run-text')?.focus();
			return;
		}
		const { workflow_id, mode, source } = run;
		await attempt(async () => {
			const workflow = await queryClient.fetchQuery({
				...workflowQueryOptions(workflowQueryAPI, workspaceID, workflow_id),
				staleTime: 0
			});
			const next = await startRun(
				workspaceID,
				workflow_id,
				workflow.revision,
				mode === 'live' ? 'live' : 'preview',
				{ ...source, body: text }
			);
			onrun?.(next.id);
		});
	}
	async function act(action: 'cancel' | 'failed_step' | 'start') {
		if (!run) return;
		const target = run;
		await attempt(async () => {
			if (action === 'cancel') return void (await cancelRun(workspaceID, target));
			const next = await retryRun(workspaceID, target, action);
			onrun?.(next.id);
		});
	}
	async function attempt(work: () => Promise<void>) {
		if (busy) return;
		busy = true;
		error = '';
		try {
			await work();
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
				<h2 class="text-lg font-semibold break-words">
					{#if linked}<a
							href={`/workflows/${run.workflow_id}`}
							class="rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
							>{run.workflow_name}</a
						>{:else}{run.workflow_name}{/if}
				</h2>
				<p class="mt-1 text-sm">
					<span class={run.state === 'failed' ? 'text-destructive' : ''}
						>{runStateLabel(run.state)}</span
					>
					<span class="text-muted-foreground"
						>· <time datetime={run.created_at} title={formatFullTimestamp(run.created_at)}
							>{formatRelativeTime(run.created_at)}</time
						></span
					>
				</p>
				<p class="mt-1 text-xs text-muted-foreground">
					{[m.workflows_run_revision({ revision: run.workflow_revision }), runModeLabel(run.mode)]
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
				{#if retryable && run.state === 'failed' && !badInput}<Button
						variant="outline"
						disabled={busy}
						onclick={() => act('failed_step')}
						><ThemeIcon role="refresh" class="size-4" />{m.workflows_retry_failed()}</Button
					>{/if}
				{#if retryable && startedWith === undefined}<Button
						variant={badInput ? 'outline' : 'ghost'}
						disabled={busy}
						onclick={() => act('start')}>{m.workflows_run_again()}</Button
					>{/if}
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
				{m.common_waiting()}: {formatDateTime(run.wake_at)}
			</p>{/if}
		{#if comment.data}<EngagementAutomation item={comment.data.item} />{/if}
		{#if publicationID}
			<div class="rounded-lg border bg-card p-4 sm:p-5">
				<RunApproval {workspaceID} {run} {publicationID} {accounts} />
			</div>
		{/if}
		{#if run.steps?.length}<div class="divide-y border-y">
				{#each run.steps as step (step.step_id)}
					{@const entry = actions[step.kind as keyof typeof actions]}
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
					{@const skippedFor =
						step.state === 'skipped' ? z.string().catch('').parse(step.output?.reason) : ''}
					<div class="flex gap-3 py-2">
						<span class="mt-1.5"
							><NodeIcon
								size="sm"
								icon={entry?.icon ?? 'settings'}
								category={entry?.category ?? 'data'}
							/></span
						>
						<Disclosure
							summary={stepDisplayName(step)}
							class="min-w-0 flex-1"
							open={step.kind === 'ai_router' || step.state === 'failed' || Boolean(skippedFor)}
						>
							{#snippet summaryEnd()}
								<span
									class="inline-flex items-center gap-1 text-xs font-normal {step.state === 'failed'
										? 'text-destructive'
										: 'text-muted-foreground'}"
									><RunMark state={step.state} class="size-3.5" />{runStateLabel(
										step.state
									)}{#if step.completed_at}<time
											class="hidden text-muted-foreground tabular-nums sm:inline"
											datetime={step.completed_at}
											title={formatFullTimestamp(step.completed_at)}
											>· {formatClockTime(step.completed_at)}</time
										>{/if}</span
								>
							{/snippet}
							<div class="pb-3">
								{#if step === failedStep && startedWith !== undefined}{@render correctText()}{/if}
								{#if step.kind === 'ai_router' && step.state === 'succeeded'}<RouterResult
										step={findStep(run.definition.steps, step.step_id)}
										output={step.output}
									/>{/if}
								{#if usage.success}<p class="mt-2 text-xs text-muted-foreground">
										{m.workflows_usage_tokens({
											count: usage.data.total_tokens
										})}{#if usage.data.cost_usd != null}
											· {m.workflows_usage_cost({ amount: usage.data.cost_usd.toFixed(6) })}{/if}
									</p>{/if}
								{#if step.error && step.error !== run.error}<p
										class="mt-3 text-sm text-destructive"
									>
										{describeRunError(step.error).message}
									</p>{/if}
								{#if skippedFor}<p class="mt-2 text-sm">{skippedFor}</p>{/if}
								{#if postID}<Button
										class="mt-3"
										size="sm"
										variant="outline"
										href={`/publications/${encodeURIComponent(postID)}`}
										>{m.workflows_edit()}</Button
									>{/if}
								{#if skippedFor || (run.state === 'failed' && step.state === 'failed')}<Disclosure
										summary={m.common_details()}>{@render stepValues(step)}</Disclosure
									>{:else}{@render stepValues(step)}{/if}
							</div>
						</Disclosure>
					</div>
				{/each}
				{#each unreached as step (step.id)}
					<div class="flex min-h-15 items-center gap-3 py-2 text-sm text-muted-foreground">
						<span class="opacity-50"
							><NodeIcon
								size="sm"
								icon={actions[step.kind].icon}
								category={actions[step.kind].category}
							/></span
						>
						<span class="min-w-0 flex-1 truncate">{stepDisplayName(step)}</span>
						<span class="text-xs">{m.workflows_not_reached()}</span>
					</div>
				{/each}
			</div>
		{:else}<p class="text-sm text-muted-foreground">
				{run.state === 'queued' ? m.workflows_queued_help() : m.workflows_no_step_data()}
			</p>{/if}
	{/if}
</div>

{#snippet stepValues(step: NonNullable<Run['steps']>[number])}
	<div class="mt-3 grid gap-3 lg:grid-cols-2">
		{#each [{ label: m.workflows_inputs(), data: step.inputs }, { label: m.workflows_outputs(), data: step.output }].filter((item, index) => index === 0 || step.state !== 'failed' || Object.keys(item.data ?? {}).length) as item (item.label)}<div
				class="h-72 overflow-hidden rounded-md border bg-muted/20"
			>
				<DataView
					label={item.label}
					value={Object.keys(item.data ?? {}).length ? item.data : undefined}
				/>
			</div>{/each}
	</div>
{/snippet}

{#snippet correctText()}
	<form
		class="max-w-2xl space-y-3 pt-1 pb-2"
		onsubmit={(event) => {
			event.preventDefault();
			void runCorrected();
		}}
	>
		<div class="space-y-2">
			<Label for="workflow-run-text">{m.workflows_run_text()}</Label>
			<Textarea
				id="workflow-run-text"
				rows={3}
				dir="auto"
				spellcheck={false}
				class="font-mono text-sm"
				value={corrected}
				aria-invalid={Boolean(problem)}
				aria-describedby={problem ? 'workflow-run-text-problem' : undefined}
				oninput={(event) =>
					(correction = { run: run?.id ?? '', text: event.currentTarget.value, problem: '' })}
			/>
			{#if problem}<p id="workflow-run-text-problem" class="text-sm text-destructive">
					{problem}
				</p>{/if}
		</div>
		<Button type="submit" size="sm" disabled={busy}>{m.workflows_run_again()}</Button>
	</form>
{/snippet}
