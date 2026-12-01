<script lang="ts">
	import type { components } from '#lib/api/types.js';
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
	<!-- One row per measure and one column per network keeps the comparison to a single screen. -->
	<div class="flex min-w-0 flex-col gap-3" data-testid="analytics-network-profile">
		<p class="text-sm text-muted-foreground">{m.analytics_network_profile_description()}</p>
		<div class="-mx-1 overflow-x-auto px-1">
			<table class="w-full min-w-[24rem] table-fixed border-collapse text-xs">
				<caption class="sr-only">{m.analytics_network_profile_title()}</caption>
				<thead>
					<tr>
						<td class="w-[30%]"></td>
						{#each networks as network (network.platform)}
							<th scope="col" class="px-1 pb-2 text-end font-medium">
								<span class="inline-flex max-w-full items-center justify-end gap-1.5">
									<span
										class="size-2 shrink-0 rounded-sm"
										style:background-color={networkSwatch(network.platform)}
										aria-hidden="true"
									></span>
									<span class="truncate">{getPlatformName(network.platform)}</span>
								</span>
							</th>
						{/each}
					</tr>
				</thead>
				<tbody>
					{#each rows as row (row.label)}
						<tr class="border-t border-border/60">
							<th scope="row" class="py-2 pe-2 text-start font-normal text-muted-foreground">
								{row.label}
							</th>
							{#each row.bars as bar (bar.platform)}
								<td class="px-1 py-2 text-end tabular-nums">
									<span class={bar.leads ? 'font-medium text-foreground' : 'text-muted-foreground'}
										>{bar.text}</span
									>
									<span
										class="ms-auto mt-1 block h-0.5 overflow-hidden rounded-full bg-muted"
										aria-hidden="true"
									>
										<span
											class="ms-auto block h-full rounded-full"
											style:width="{bar.width}%"
											style:background-color={networkSwatch(bar.platform)}
										></span>
									</span>
								</td>
							{/each}
						</tr>
					{/each}
				</tbody>
			</table>
		</div>
	</div>
{/if}
