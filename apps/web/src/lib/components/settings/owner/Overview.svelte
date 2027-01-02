<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import Insights from './Insights.svelte';
	import { Button } from '@openpost/ui/components/button';
	import AppSelect from '#lib/components/app-select.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';
	import { formatRelativeTime } from '#lib/relative-time.ts';
	import { formatCount, formatMoney } from '#lib/format-number.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { planName } from './Customer.ts';
	import { priorities, sources } from './issues.ts';
	let {
		data,
		failed,
		retry,
		billing,
		onCustomer,
		onMessage,
		onFilter,
		onInbox,
		onIssue
	}: {
		data: components['schemas']['OwnerOverviewOutputBody'] | undefined;
		failed: boolean;
		retry: () => void;
		billing: boolean;
		onCustomer: (userId: string) => void;
		onMessage: (userId: string) => void;
		onFilter: (filter: string) => void;
		onInbox: () => void;
		onIssue: (issueId: string, feedback: boolean) => void;
	} = $props();
	let filter = $state('all');
	const rows = $derived(
		(data?.attention ?? []).filter(
			(row) =>
				filter === 'all' || (filter === 'reply' ? row.reason === 'reply' : row.reason !== 'reply')
		)
	);
	const metrics = $derived(
		data
			? [
					{ label: m.owner_replies(), count: data.replies, action: onInbox },
					{ label: m.owner_trials(), count: data.trials, action: () => onFilter('trialing') },
					{ label: m.owner_active(), count: data.active, action: () => onFilter('active') },
					{
						label: m.settings_billing_status_past_due(),
						count: data.past_due,
						action: () => onFilter('past_due')
					}
				]
			: []
	);
	function reason(value: string) {
		switch (value) {
			case 'trial':
				return m.owner_trial_no_post();
			case 'blocked':
				return m.owner_trial_failed();
			case 'connect':
				return m.owner_trial_no_channel();
			case 'reply':
				return m.owner_replies();
			case 'reminder':
				return m.owner_due();
			case 'payment':
				return m.owner_payment();
			case 'canceling':
				return m.owner_ending();
			case 'active':
				return m.settings_billing_status_active();
			case 'trialing':
				return m.settings_billing_status_trialing();
			case 'canceled':
				return m.settings_billing_status_canceled();
			case 'past_due':
				return m.settings_billing_status_past_due();
			case 'paused':
				return m.workflows_paused();
			default:
				return value;
		}
	}
	function level(value: string) {
		return priorities().find((p) => p.value === value)?.label;
	}
</script>

{#if failed}
	<InlineNotice tone={data ? 'warning' : 'error'} message={m.owner_error()}
		>{#snippet actions()}<Button variant="outline" onclick={retry}>{m.common_retry()}</Button
			>{/snippet}</InlineNotice
	>
{:else if !data}
	<PageLoading label={m.common_loading()} />
{/if}
{#if data}
	<div
		class="grid min-w-0 grid-cols-2 gap-px overflow-hidden rounded-xl border bg-border md:grid-cols-4"
	>
		{#each metrics as metric (metric.label)}
			<button
				class="flex min-w-0 flex-col justify-between gap-1 bg-background p-3 text-start hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:p-4"
				onclick={metric.action}
			>
				<span class="text-sm wrap-anywhere text-muted-foreground">{metric.label}</span>
				<span class="text-2xl font-semibold tabular-nums">{formatCount(metric.count)}</span>
			</button>
		{/each}
	</div>
	<div class="owner-split grid min-w-0 gap-6">
		<div class="min-w-0 space-y-5">
			{#if billing}
				<h3 class="font-medium">{m.owner_recent()}</h3>
				<ItemList>
					{#each data.billing as row (row.organization_id)}
						<ItemRow onclick={() => onCustomer(row.user_id)}>
							{#snippet title()}<bdi>{row.organization}</bdi> · {reason(row.reason)}{/snippet}
							{#snippet detail()}<bdi>{row.name}</bdi> · {planName(row.preview)} · {formatRelativeTime(
									row.since
								)}{/snippet}
						</ItemRow>
					{:else}<li class="py-4 text-sm text-muted-foreground">{m.owner_no_bills()}</li>{/each}
				</ItemList>
			{:else}
				<section class="space-y-2">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<h3 class="font-medium">{m.common_needs_attention()}</h3>
						<AppSelect
							class="w-auto max-w-full"
							size="sm"
							bind:value={filter}
							ariaLabel={m.owner_focus()}
							options={[
								{ value: 'all', label: m.common_all(), icon: 'filter' },
								{ value: 'reply', label: m.owner_replies_label(), icon: 'reply' },
								{ value: 'other', label: m.owner_other(), icon: 'inbox' }
							]}
						/>
					</div>
					{#if data.alert_delivery === 'rejected'}
						<InlineNotice tone="error" message={m.owner_alerts_rejected()} />
					{:else if data.alert_delivery === 'retrying'}
						<InlineNotice tone="warning" message={m.owner_alerts_retrying()} />
					{/if}
					<ItemList>
						{#each rows as row (row.user_id)}
							<ItemRow
								onclick={() =>
									row.reason === 'reply' || row.reason === 'reminder'
										? onMessage(row.user_id)
										: onCustomer(row.user_id)}
							>
								{#snippet title()}<bdi>{row.name}</bdi>
									{#if row.priority === 'urgent' || row.priority === 'high'}<span
											class="ms-1 text-xs font-medium text-destructive">{level(row.priority)}</span
										>{/if}
								{/snippet}
								{#snippet detail()}<span class="block wrap-anywhere whitespace-normal"
										>{reason(row.reason)}{#if row.since}
											· {['trial', 'blocked', 'connect'].includes(row.reason)
												? m.owner_trial_ends({ time: formatRelativeTime(row.since) })
												: formatRelativeTime(row.since)}{/if}</span
									>
									{#if row.preview || row.organization}<bdi class="block truncate"
											>{row.preview || row.organization}</bdi
										>{/if}{/snippet}
							</ItemRow>
						{:else}
							{#if !data.alert_delivery || filter !== 'all'}
								<li class="py-5 text-sm text-muted-foreground">
									{filter === 'all' ? m.owner_no_tasks() : m.video_editor_transcript_search_empty()}
								</li>
							{/if}
						{/each}
					</ItemList>
				</section>
				{#if data.signals.length}
					<section class="space-y-2">
						<h3 class="font-medium">{m.owner_urgent_flags()}</h3>
						<ItemList
							>{#each data.signals as incident (incident.id)}
								<ItemRow onclick={() => onIssue(incident.id, incident.source === 'feedback')}>
									{#snippet title()}<bdi>{incident.title}</bdi>{/snippet}
									{#snippet detail()}{level(incident.priority)} · {incident.source === 'feedback'
											? m.review_feedback()
											: (sources().find((s) => s.value === incident.source)?.label ??
												incident.source)}{/snippet}
								</ItemRow>
							{/each}</ItemList
						>
					</section>
				{/if}
			{/if}
		</div>
		<div class="min-w-0 space-y-4">
			<section class="space-y-1 rounded-xl border p-4">
				<h3 class="text-sm font-medium">{m.owner_revenue()}</h3>
				{#if data.unknown_prices}
					<p class="text-sm text-muted-foreground">{m.owner_price_unknown()}</p>
				{:else}
					<div class="text-2xl font-semibold tabular-nums">
						{formatMoney(data.monthly_usd)}
					</div>
					<p class="text-xs leading-relaxed text-muted-foreground">{m.owner_estimate()}</p>
				{/if}
			</section>
			<div class="divide-y">
				{#each [[m.owner_ending(), data.canceling, 'canceling'], [m.owner_ended(), data.canceled, 'canceled'], [m.owner_tests(), data.test_accounts, 'test']] as [label, count, id] (id)}
					<button
						class="flex w-full items-center justify-between gap-2 rounded-sm py-3 text-start text-sm hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
						onclick={() => onFilter(String(id))}
						>{label}<span class="font-medium tabular-nums">{formatCount(Number(count))}</span
						></button
					>
				{/each}
			</div>
			<p class="text-xs leading-relaxed text-muted-foreground">{m.owner_excluded()}</p>
		</div>
	</div>
	{#if data.activity?.length}
		<div class="border-t pt-5"><Insights {data} /></div>
	{/if}
{/if}

<style>
	.owner-split {
		grid-template-columns: minmax(0, 1fr);
	}
	@container (min-width:42rem) {
		.owner-split {
			grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
		}
	}
</style>
