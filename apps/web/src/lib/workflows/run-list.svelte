<script lang="ts">
	import type { SocialAccount } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { isAbortError, toUserMessage } from '#lib/errors.ts';
	import { formatRelativeTime } from '#lib/format-relative-time.ts';
	import { formatActivityTime, formatClockTime, formatFullTimestamp } from '#lib/relative-time.ts';
	import { showToast } from '#lib/toast.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { retryRun } from './api';
	import { findStep, runModeLabel, runStateLabel, stepDisplayName } from './catalog';
	import { describeRunError } from './readiness';
	import { canRetryRun, runResult } from './run-facts';
	import { failedOnBadInput } from './run-correction';
	import WaitingRun from './waiting-run.svelte';

	type RunSummary = components['schemas']['WorkflowRunSummary'];
	let {
		workspaceID,
		runs,
		accounts,
		onopen
	}: {
		workspaceID: string;
		runs: RunSummary[];
		accounts: SocialAccount[];
		onopen: (id: string) => void;
	} = $props();
	const role = $derived(workspaceCtx.currentWorkspace?.role);
	const waiting = $derived(runs.filter((run) => run.state === 'awaiting_approval'));
	const days = $derived.by(() => {
		const groups = new Map<string, RunSummary[]>();
		for (const run of runs) {
			if (run.state === 'awaiting_approval') continue;
			const day = new Date(run.created_at).toDateString();
			groups.set(day, [...(groups.get(day) ?? []), run]);
		}
		return [...groups].map(([day, items]) => ({ day, label: dayLabel(new Date(day)), items }));
	});
	function dayLabel(day: Date): string {
		const today = new Date();
		if (day.toDateString() === today.toDateString()) return m.common_today();
		const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
		if (day.toDateString() === yesterday.toDateString()) return m.notifications_group_yesterday();
		return new Intl.DateTimeFormat(getLocaleTag(), {
			weekday: 'short',
			day: 'numeric',
			month: 'short',
			year: day.getFullYear() === today.getFullYear() ? undefined : 'numeric'
		}).format(day);
	}

	function outcome(run: RunSummary): string {
		if (run.state === 'failed') {
			const failed = run.steps?.find((step) => step.state === 'failed');
			const step = failed && findStep(run.definition.steps, failed.step_id);
			const message = run.error ? describeRunError(run.error).message : runStateLabel(run.state);
			return step ? `${stepDisplayName(step)}: ${message}` : message;
		}
		if (run.state === 'succeeded' && run.mode === 'live') return runResult(run);
		if (run.state === 'waiting' && run.wake_at)
			return `${m.common_waiting()}: ${formatActivityTime(run.wake_at)}`;
		return runStateLabel(run.state);
	}
	let retrying = $state('');
	async function retry(run: RunSummary) {
		if (retrying) return;
		const ws = workspaceID;
		retrying = run.id;
		try {
			const next = await retryRun(ws, run, 'failed_step');
			if (ws === workspaceID) onopen(next.id);
		} catch (cause) {
			if (!isAbortError(cause))
				showToast(toUserMessage(cause, m.workflows_operation_failed()), 'error');
		} finally {
			retrying = '';
		}
	}
</script>

<div class="space-y-8">
	{#if waiting.length}
		<section class="space-y-3" aria-labelledby="runs-waiting">
			<h2 id="runs-waiting" class="text-sm font-medium">{m.workflows_waiting_heading()}</h2>
			{#each waiting as run (run.id)}
				<div class="rounded-lg border bg-card p-4 sm:p-5">
					<div class="mb-4 flex items-baseline justify-between gap-3">
						<button
							id={`workflow-run-${run.id}`}
							type="button"
							class="min-w-0 rounded-sm text-start text-base font-medium break-words underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
							onclick={() => onopen(run.id)}>{run.workflow_name}</button
						>
						<time
							class="shrink-0 text-xs text-muted-foreground"
							datetime={run.created_at}
							title={formatFullTimestamp(run.created_at)}>{formatRelativeTime(run.created_at)}</time
						>
					</div>
					<WaitingRun {workspaceID} {run} {accounts} onopen={() => onopen(run.id)} />
				</div>
			{/each}
		</section>
	{/if}
	{#each days as { day, label, items } (day)}
		<section aria-labelledby={`runs-${day}`}>
			<h2 id={`runs-${day}`} class="pb-2 text-sm font-medium text-muted-foreground">{label}</h2>
			<ul class="divide-y border-y">
				{#each items as run (run.id)}
					{@const fix =
						run.state === 'failed' && run.error ? describeRunError(run.error).fix : undefined}
					<li
						class="relative flex flex-wrap items-center gap-x-4 gap-y-2 px-2 py-3 transition-colors hover:bg-muted/50 sm:flex-nowrap"
					>
						<span class="w-16 shrink-0 text-xs text-muted-foreground tabular-nums"
							><time datetime={run.created_at} title={formatFullTimestamp(run.created_at)}
								>{formatClockTime(run.created_at)}</time
							></span
						>
						<span class="flex size-5 shrink-0 items-center justify-center" aria-hidden="true">
							{#if run.state === 'failed'}<ProtectedIcon
									icon="warning"
									class="size-4 text-destructive"
								/>
							{:else if run.state === 'succeeded'}<ThemeIcon
									role="check"
									class="size-4 text-success-foreground"
								/>
							{:else}<ThemeIcon role="time" class="size-4 text-muted-foreground" />{/if}
						</span>
						<button
							id={`workflow-run-${run.id}`}
							type="button"
							class="min-w-0 flex-1 text-start after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
							onclick={() => onopen(run.id)}
						>
							<span class="block text-sm font-medium break-words">{run.workflow_name}</span>
							<span
								class="mt-0.5 line-clamp-2 block text-sm break-words {run.state === 'failed'
									? 'text-destructive'
									: 'text-muted-foreground'}"
								>{outcome(run)}{#if run.mode !== 'live'}
									· {runModeLabel(run.mode)}{/if}</span
							>
						</button>
						<!-- On phones the action takes its own line, so the message keeps its width. -->
						<span
							class="pointer-events-none relative z-10 flex justify-end *:pointer-events-auto empty:hidden max-sm:basis-full"
							>{#if fix}<Button
									size="sm"
									variant="outline"
									href={fix.href}
									target={fix.external ? '_blank' : undefined}
									rel={fix.external ? 'noopener noreferrer' : undefined}>{fix.label}</Button
								>
							{:else if run.state === 'failed' && !failedOnBadInput(run) && canRetryRun(run, role)}<Button
									size="sm"
									variant="outline"
									disabled={Boolean(retrying)}
									aria-describedby={`workflow-run-${run.id}`}
									onclick={() => retry(run)}
									><ThemeIcon role="refresh" class="size-4" />{m.workflows_retry_failed()}</Button
								>{/if}</span
						>
					</li>
				{/each}
			</ul>
		</section>
	{/each}
</div>
