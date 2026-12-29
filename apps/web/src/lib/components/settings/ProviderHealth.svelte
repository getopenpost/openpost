<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { providerHealthQueryOptions, OpenPostQueryError } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import * as Select from '@openpost/ui/components/select';
	import { adminQueryAPI } from '#lib/query/admin.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatRelativeTime, formatFullTimestamp } from '#lib/relative-time.ts';
	import { getPlatformName } from '#lib/utils.ts';

	let { userID }: { userID: string } = $props();
	let hours = $state('24');
	let provider = $state('all');
	let expanded = $state('');
	const windows = $derived([
		{ value: '1', label: m.provider_health_hour() },
		{ value: '24', label: m.provider_health_day() },
		{ value: '168', label: m.provider_health_week() }
	] as const);
	const kinds = $derived({
		failed: m.provider_health_failed(),
		follow_up: m.provider_health_follow_up(),
		uncertain: m.provider_health_uncertain(),
		overdue: m.provider_health_overdue()
	});
	const limits = $derived({
		throttle: m.provider_health_throttle(),
		daily: m.provider_health_daily(),
		credits: m.provider_health_credits(),
		project: m.provider_health_project(),
		none: ''
	});
	const health = createQuery(() =>
		providerHealthQueryOptions(
			adminQueryAPI,
			userID,
			windows.find((w) => w.value === hours)?.value ?? '24'
		)
	);
	const denied = $derived(
		health.error instanceof OpenPostQueryError &&
			(health.error.status === 401 || health.error.status === 403)
	);
	const report = $derived(denied ? undefined : health.data);
	const networks = $derived(report?.networks ?? []);
	const visible = $derived(
		networks
			.filter((n) => provider === 'all' || provider === n.provider)
			.sort(
				(a, b) =>
					b.uncertain - a.uncertain ||
					b.failed - a.failed ||
					b.overdue - a.overdue ||
					b.reconnect - a.reconnect ||
					b.follow_up - a.follow_up
			)
	);
	const usd = $derived(
		new Intl.NumberFormat(getLocaleTag(), {
			style: 'currency',
			currency: 'USD',
			maximumFractionDigits: 6
		})
	);
	function name(key: string) {
		return key === 'unknown' ? m.links_unknown() : getPlatformName(key);
	}
</script>

{#snippet timestamp(value?: string | null)}
	{#if value}
		<Tip label={formatFullTimestamp(value)}>
			{#snippet trigger(tipProps)}
				<time {...tipProps} tabindex="-1" datetime={value} aria-label={formatFullTimestamp(value)}
					>{formatRelativeTime(value, Date.parse(report?.as_of ?? ''))}</time
				>
			{/snippet}
		</Tip>
	{:else}
		{m.links_unknown()}
	{/if}
{/snippet}

<section
	id="provider-health"
	aria-label={m.provider_health_title()}
	class="min-w-0 space-y-3 text-sm"
>
	<SectionHeader title={m.provider_health_title()}>
		{#snippet actions()}
			<Select.Root bind:value={hours}>
				<Select.Trigger aria-label={m.provider_health_window()}
					>{windows.find((w) => w.value === hours)?.label}</Select.Trigger
				>
				<Select.Content>
					{#each windows as w (w.value)}
						<Select.Item value={w.value}>{w.label}</Select.Item>
					{/each}
				</Select.Content>
			</Select.Root>
			<Select.Root bind:value={provider}>
				<Select.Trigger aria-label={m.engagement_filter_platform()}
					>{provider === 'all' ? m.common_all_networks() : name(provider)}</Select.Trigger
				>
				<Select.Content>
					<Select.Item value="all">{m.common_all_networks()}</Select.Item>
					{#each networks as n (n.provider)}
						<Select.Item value={n.provider}>{name(n.provider)}</Select.Item>
					{/each}
				</Select.Content>
			</Select.Root>
			<Button
				variant="outline"
				size="sm"
				disabled={health.isFetching}
				onclick={() => health.refetch()}>{m.common_refresh()}</Button
			>
		{/snippet}
	</SectionHeader>
	{#if health.error}
		<InlineNotice tone={report ? 'warning' : 'error'} message={m.provider_health_load_failed()} />
	{/if}
	{#if health.isPending}
		<PageLoading layout="list" label={m.common_loading()} items={2} />
	{:else if report}
		<p class="text-muted-foreground">{m.provider_health_guide()}</p>
		<div class="divide-y">
			{#each visible as n (n.provider)}
				<div class="space-y-3 py-4">
					<div class="flex flex-wrap items-baseline gap-x-4 gap-y-1">
						<h3 class="font-semibold">{name(n.provider)}</h3>
						<span class="text-xs text-muted-foreground"
							>{m.provider_health_success()} · {@render timestamp(n.last_success)}</span
						>
						{#if n.incidents?.length}
							<a
								class="ms-auto underline underline-offset-4"
								href={`#health-incidents-${n.provider}`}
								onclick={() => (expanded = n.provider)}>{m.provider_health_incidents()}</a
							>
						{/if}
					</div>
					<dl class="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
						{#each [[kinds.failed, n.failed], [kinds.follow_up, n.follow_up], [kinds.uncertain, n.uncertain], [kinds.overdue, n.overdue], [m.provider_health_reconnect(), n.reconnect]] as metric (metric[0])}
							<div>
								<dt class="text-xs text-muted-foreground">{metric[0]}</dt>
								<dd class="font-semibold tabular-nums">{metric[1]}</dd>
							</div>
						{/each}
					</dl>
					{#if expanded === n.provider && n.incidents?.length}
						<section
							id={`health-incidents-${n.provider}`}
							tabindex="-1"
							class="space-y-2 border-t pt-2"
						>
							<div class="flex items-center justify-between gap-3">
								<h4 class="font-medium">{m.provider_health_incident()}</h4>
								<Button size="sm" variant="ghost" onclick={() => (expanded = '')}
									>{m.common_close()}</Button
								>
							</div>
							{#if n.uncertain}<InlineNotice
									tone="warning"
									message={m.provider_health_check()}
								/>{/if}
							{#each n.incidents as incident (incident.kind + ':' + incident.limit + ':' + incident.code)}
								<div class="space-y-1 text-sm wrap-anywhere">
									<p>
										{kinds[incident.kind]} · {m.provider_health_posts({ count: incident.posts })}
										{#if limits[incident.limit]}
											· {limits[incident.limit]}{/if}
										· <code>{incident.code === 'unknown' ? m.links_unknown() : incident.code}</code>
									</p>
									<p class="text-xs text-muted-foreground">
										{@render timestamp(incident.latest)} · {m.workflows_post()}
										{incident.publication_id}
										· {m.workflows_source()}
										{incident.source === 'unknown' ? m.links_unknown() : incident.source}
									</p>
								</div>
							{/each}
						</section>
					{/if}
				</div>
			{:else}
				<p class="py-3 text-muted-foreground">{m.provider_health_empty()}</p>
			{/each}
		</div>
		{#if provider === 'all' || provider === 'x'}
			<p>
				<span class="font-medium">{m.provider_health_x()}</span> · {report.x_usage
					? m.provider_health_usage({
							units: report.x_usage.units,
							cost: usd.format(report.x_usage.cost_microusd / 1_000_000)
						})
					: m.links_unknown()}
			</p>
		{/if}
		<div class="space-y-1">
			<h3 class="font-medium">{m.provider_health_queue()}</h3>
			{#each report.lanes ?? [] as lane (lane.lane)}
				<p class="text-muted-foreground">
					<span class="font-medium text-foreground">{lane.lane.replaceAll('_', ' ')}</span> · {m.provider_health_lane(
						lane
					)}
					{#if lane.oldest_due}
						· {m.provider_health_oldest({
							time: formatRelativeTime(lane.oldest_due, Date.parse(report.as_of))
						})}{/if}
				</p>
			{:else}
				<p class="text-muted-foreground">{m.provider_health_empty_queue()}</p>
			{/each}
		</div>
		<p class="text-xs text-muted-foreground">
			{m.common_last_updated({ date: formatFullTimestamp(report.as_of) })}
		</p>
	{/if}
</section>
