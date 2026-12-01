<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { networkSwatch } from '#lib/network-colors.ts';

	type Performance = components['schemas']['AccountPerformance'];
	let {
		items,
		formatValue
	}: {
		items: Performance[];
		formatValue: (value: number) => string;
	} = $props();

	/** More networks than this makes each measure too tall to compare; the strongest ones stay. */
	const MAX_NETWORKS = 4;

	type Totals = {
		platform: string;
		visibility: number;
		visibilityMeasured: boolean;
		engagement: number;
		engagementMeasured: boolean;
		followers: number;
		growth: number;
		posts: number;
	};

	// Accounts on the same network add up; unmeasured metrics stay unmeasured instead of zero.
	const networks = $derived.by(() => {
		const byPlatform = new Map<string, Totals>();
		for (const item of items) {
			const current = byPlatform.get(item.platform) ?? {
				engagement: 0,
				engagementMeasured: false,
				followers: 0,
				growth: 0,
				platform: item.platform,
				posts: 0,
				visibility: 0,
				visibilityMeasured: false
			};
			if (item.visibility.measured > 0) {
				current.visibility += item.visibility.value;
				current.visibilityMeasured = true;
			}
			if (item.engagement.measured > 0) {
				current.engagement += item.engagement.value;
				current.engagementMeasured = true;
			}
			current.followers += item.followers ?? 0;
			current.growth += Math.max(0, item.follower_delta ?? 0);
			current.posts += item.publication_count;
			byPlatform.set(item.platform, current);
		}
		return [...byPlatform.values()]
			.toSorted(
				(left, right) => right.visibility + right.followers - (left.visibility + left.followers)
			)
			.slice(0, MAX_NETWORKS);
	});

	const percent = $derived(
		new Intl.NumberFormat(getLocaleTag(), { maximumFractionDigits: 1, style: 'percent' })
	);
	const measures = $derived([
		{
			label: m.analytics_visibility(),
			read: (n: Totals) => (n.visibilityMeasured ? n.visibility : null),
			text: formatValue
		},
		{
			label: m.analytics_summary_engagement(),
			read: (n: Totals) => (n.engagementMeasured ? n.engagement : null),
			text: formatValue
		},
		{
			label: m.analytics_engagement_rate(),
			read: (n: Totals) =>
				n.visibilityMeasured && n.engagementMeasured && n.visibility > 0
					? n.engagement / n.visibility
					: null,
			text: (value: number) => percent.format(value)
		},
		{ label: m.analytics_summary_followers(), read: (n: Totals) => n.followers, text: formatValue },
		{
			label: m.analytics_follower_growth(),
			read: (n: Totals) => n.growth,
			text: (value: number) => `+${formatValue(value)}`
		},
		{ label: m.analytics_distinct_posts(), read: (n: Totals) => n.posts, text: formatValue }
	]);

	// Each measure is read against its own leader, so one large audience cannot flatten the rest.
	const rows = $derived(
		measures.map((measure) => {
			const values = networks.map((network) => measure.read(network));
			const leader = Math.max(0, ...values.map((value) => value ?? 0));
			return {
				label: measure.label,
				bars: networks.map((network, index) => {
					const value = values[index] ?? null;
					return {
						platform: network.platform,
						name: getPlatformName(network.platform),
						text: value === null ? '-' : measure.text(value),
						// A non-zero value always shows a sliver, so it never reads as missing.
						width: value && leader > 0 ? Math.max(2, (value / leader) * 100) : 0,
						leads: value !== null && leader > 0 && value === leader
					};
				})
			};
		})
	);
</script>

{#if networks.length >= 2}
	<div
		class="flex min-w-0 flex-col gap-4"
		role="group"
		aria-label={m.analytics_network_profile_title()}
		data-testid="analytics-network-profile"
	>
		<p class="text-sm text-muted-foreground">{m.analytics_network_profile_description()}</p>
		<ul class="flex flex-wrap gap-x-4 gap-y-1.5 text-sm" aria-hidden="true">
			{#each networks as network (network.platform)}
				<li class="flex items-center gap-1.5">
					<span
						class="size-2.5 shrink-0 rounded-sm"
						style:background-color={networkSwatch(network.platform)}
					></span>
					<PlatformIcon platform={network.platform} class="size-3.5 shrink-0" />
					<span>{getPlatformName(network.platform)}</span>
				</li>
			{/each}
		</ul>
		<dl class="grid gap-3">
			{#each rows as row (row.label)}
				<div class="grid gap-1">
					<dt class="text-xs font-medium text-muted-foreground">{row.label}</dt>
					{#each row.bars as bar (bar.platform)}
						<dd class="grid grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-3 leading-4">
							<span class="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
								<span
									class="block h-full rounded-full"
									style:width="{bar.width}%"
									style:background-color={networkSwatch(bar.platform)}
								></span>
							</span>
							<span
								class="truncate text-end text-xs tabular-nums {bar.leads
									? 'font-medium text-foreground'
									: 'text-muted-foreground'}"
							>
								<span class="sr-only">{bar.name}: </span>{bar.text}
							</span>
						</dd>
					{/each}
				</div>
			{/each}
		</dl>
	</div>
{/if}
