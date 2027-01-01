<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { repostAutomationQueryOptions } from '@openpost/query-catalog';
	import { externalHref } from '#lib/leave-app.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import { formatDateTime } from '#lib/relative-time.ts';
	let { workspaceID }: { workspaceID: string } = $props();
	const query = createQuery(() => ({
		...repostAutomationQueryOptions(schedulingQueryAPI, workspaceID),
		refetchInterval: 15000
	}));
	function freshnessReason(code?: string) {
		switch (code) {
			case 'freshness_time_sensitive':
				return m.repost_freshness_time_sensitive();
			case 'freshness_uncertain':
				return m.repost_freshness_uncertain();
			case 'freshness_unavailable':
				return m.repost_freshness_unavailable();
			default:
				return '';
		}
	}
	function status(value: string): string {
		return value === 'pending'
			? m.common_waiting()
			: value === 'ready'
				? m.common_queued()
				: value === 'succeeded'
					? m.common_completed()
					: value === 'failed'
						? m.activity_status_failed()
						: m.workflows_skipped();
	}
</script>

{#if query.error}<InlineNotice tone="error" message={String(query.error)} />
{:else if query.isPending}<PageLoading layout="list" items={3} />
{:else if !query.data?.executions?.length}<EmptyState
		themeIconRole="history"
		title={m.workflows_no_runs()}
	/>
{:else}
	<div class="divide-y">
		{#each query.data.executions as run (run.id)}
			{@const reason = freshnessReason(run.error_code)}
			<Disclosure
				class="py-3"
				description={reason}
				summary={run.policy_name || m.composer_repost_custom()}
			>
				{#snippet summaryEnd()}
					<span class="flex flex-col items-end text-xs font-normal text-muted-foreground">
						<span>{status(run.status)} · {run.current_stage}/{run.total_stages}</span>
						<time class="hidden sm:block" datetime={run.created_at}
							>{formatDateTime(run.created_at)}</time
						>
					</span>
				{/snippet}
				<div class="mt-3 space-y-3 text-sm">
					<time class="block text-xs text-muted-foreground sm:hidden" datetime={run.created_at}
						>{formatDateTime(run.created_at)}</time
					>
					<p>
						{query.data.accounts?.find((account) => account.id === run.target_account_id)
							?.username || run.target_account_id}
					</p>
					{#if run.next_check_at && (run.status === 'pending' || run.status === 'ready')}<p>
							{m.common_waiting()}: {formatDateTime(run.next_check_at)}
						</p>{/if}
					{#if run.error && !reason}<InlineNotice
							tone={run.status === 'failed' ? 'error' : 'info'}
							message={run.error}
						/>{/if}
					{#each run.history ?? [] as stage}<p>
							{stage.stage}/{run.total_stages} · {formatDateTime(
								stage.executed_at
							)}{#if externalHref(stage.external_url)}
								· <a
									class="underline underline-offset-4"
									href={externalHref(stage.external_url)}
									target="_blank"
									rel="noopener noreferrer">{m.common_open_post()}</a
								>{/if}
						</p>{/each}
					<Button variant="outline" href={`/publications/${run.publication_id}`}
						>{m.common_open_post()}</Button
					>
					<Disclosure
						summary={m.workflows_details()}
						summaryClass="text-xs font-normal text-muted-foreground"
					>
						<pre class="max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs">{JSON.stringify(
								{ rule: run.rule, history: run.history },
								null,
								2
							)}</pre>
					</Disclosure>
				</div>
			</Disclosure>
		{/each}
	</div>
{/if}
