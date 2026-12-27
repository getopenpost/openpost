<script lang="ts">
	import { BarChart, DonutChart } from '@openpost/ui/components/dither';
	import type { components } from '#lib/api/types.js';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { formatCount } from '#lib/format-number.ts';

	let { data }: { data: components['schemas']['OwnerOverviewOutputBody'] } = $props();
	type Series = 'signups' | 'published' | 'messages';
	let active = $state<Series>('signups');
	const formatDay = $derived(
		new Intl.DateTimeFormat(getLocaleTag(), { day: 'numeric', month: 'short', timeZone: 'UTC' })
	);
	const days = $derived(
		data.activity.map((day) => ({
			...day,
			day: formatDay.format(new Date(day.date + 'T00:00:00Z'))
		}))
	);
	const series = $derived([
		{ key: 'signups', label: m.settings_instance_new_users(), color: 'orange' },
		{ key: 'published', label: m.settings_usage_published_posts(), color: 'purple' },
		{ key: 'messages', label: m.settings_provider_cost_dm_received(), color: 'green' }
	] as const);
	const current = $derived(series.find((s) => s.key === active) ?? series[0]);
	const slices = $derived(
		[
			{ key: 'trialing', label: m.settings_billing_status_trialing(), color: 'purple' },
			{ key: 'active', label: m.settings_billing_status_active(), color: 'green' },
			{ key: 'past_due', label: m.settings_billing_status_past_due(), color: 'red' },
			{ key: 'canceling', label: m.owner_ending(), color: 'orange' },
			{ key: 'canceled', label: m.settings_billing_status_canceled(), color: 'grey' },
			{ key: 'paused', label: m.owner_billing_paused(), color: 'pink' }
		]
			.map((s) => ({ ...s, value: data.billing.filter((row) => row.reason === s.key).length }))
			.filter((s) => s.value > 0)
	);
</script>

<div class="insights min-w-0">
	<section class="min-w-0 space-y-3">
		<div class="flex flex-wrap items-baseline justify-between gap-1">
			<h3 class="font-medium">{m.owner_activity()}</h3>
			<span class="text-xs text-muted-foreground">{m.owner_fourteen()}</span>
		</div>
		<div class="flex flex-wrap gap-1" role="group" aria-label={m.owner_activity()}>
			{#each series as item (item.key)}
				<button
					aria-pressed={active === item.key}
					class="min-w-0 grow basis-24 rounded-md border border-transparent px-2 py-1.5 text-start text-xs text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-border aria-pressed:bg-muted/60 aria-pressed:text-foreground"
					onclick={() => (active = item.key)}
				>
					<span class="block wrap-anywhere">{item.label}</span>
					<span class="block text-lg font-semibold text-foreground tabular-nums"
						>{formatCount(days.reduce((n, day) => n + day[item.key], 0))}</span
					>
				</button>
			{/each}
		</div>
		{#if days.some((d) => d[active] > 0)}
			<BarChart
				data={days}
				x="day"
				height={165}
				series={[{ value: active, label: current.label, color: current.color }]}
				legend={false}
				highlight="max"
				locale={getLocaleTag()}
				format={formatCount}
				ariaLabel={current.label}
			/>
		{:else}
			<div
				class="grid min-h-28 place-items-center border-y border-dashed px-3 text-center text-sm text-muted-foreground"
				role="status"
			>
				{m.settings_instance_chart_no_activity()}
			</div>
		{/if}
	</section>
	<section class="min-w-0 space-y-3">
		<h3 class="font-medium">{m.owner_subscriptions()}</h3>
		{#if slices.length}
			<DonutChart
				data={slices}
				label={m.analytics_split_total()}
				size={142}
				thickness={0.28}
				locale={getLocaleTag()}
				format={formatCount}
			/>
			{#if data.billing.length === 25}<p class="text-xs text-muted-foreground">
					{m.owner_last_25()}
				</p>{/if}
		{:else}
			<p class="text-sm text-muted-foreground">{m.owner_no_bills()}</p>
		{/if}
	</section>
</div>

<style>
	.insights {
		display: grid;
		gap: 1.5rem;
		grid-template-columns: minmax(0, 1fr);
	}
	.insights :global(.legend) {
		min-width: 0;
		width: 100%;
	}
	.insights :global(.donut) {
		gap: 0.75rem;
		flex-direction: column;
	}
	@container (min-width:42rem) {
		.insights {
			grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr);
		}
		.insights section + section {
			border-inline-start: 1px solid var(--border);
			padding-inline-start: 1.5rem;
		}
	}
</style>
