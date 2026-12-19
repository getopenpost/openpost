<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import { DonutChart, type DonutSlice } from '@openpost/ui/components/dither';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { networkColor, OTHER_NETWORK_COLOR } from '#lib/network-colors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';

	type Account = components['schemas']['AccountOverview'];
	let {
		accounts,
		formatValue
	}: {
		accounts: Account[];
		formatValue: (value: number) => string;
	} = $props();

	/** Named networks before the rest share one grey slice. */
	const maximumNamedNetworks = 5;
	type Slice = DonutSlice & { platform: string | null; accounts: number };
	// Followers add up per network, so each slice keeps the colour its network has in every chart.
	const slices = $derived.by((): Slice[] => {
		const byNetwork = new Map<string, { followers: number; accounts: number }>();
		for (const account of accounts) {
			if (account.platform === 'youtube') continue;
			const followers = account.metrics.followers;
			if (!Number.isFinite(followers) || followers <= 0) continue;
			const current = byNetwork.get(account.platform) ?? { followers: 0, accounts: 0 };
			byNetwork.set(account.platform, {
				followers: current.followers + followers,
				accounts: current.accounts + 1
			});
		}
		const measured = [...byNetwork.entries()].toSorted(
			(left, right) => right[1].followers - left[1].followers
		);
		const named: Slice[] = measured.slice(0, maximumNamedNetworks).map(([platform, total]) => ({
			platform,
			accounts: total.accounts,
			key: platform,
			label: getPlatformName(platform),
			value: total.followers,
			color: networkColor(platform)
		}));
		const rest = measured.slice(maximumNamedNetworks);
		const other = rest.reduce((sum, [, total]) => sum + total.followers, 0);
		return other > 0
			? [
					...named,
					{
						platform: null,
						accounts: rest.reduce((sum, [, total]) => sum + total.accounts, 0),
						color: OTHER_NETWORK_COLOR,
						key: 'other',
						label: m.analytics_other_networks(),
						value: other
					}
				]
			: named;
	});
</script>

<div class="min-w-0" aria-label={m.analytics_audience_by_network()} role="group">
	{#if slices.length > 0}
		<DonutChart
			data={slices}
			label={m.analytics_summary_followers()}
			size={200}
			format={formatValue}
			locale={getLocaleTag()}
			testId="analytics-composition-chart"
		>
			{#snippet legendLabel(slice: DonutSlice)}
				{@const network = slice as Slice}
				<span class="flex min-w-0 items-center gap-2">
					{#if network.platform}<PlatformIcon
							platform={network.platform}
							class="size-3.5 shrink-0"
						/>{/if}
					<span class="truncate">{slice.label}</span>
					{#if network.accounts > 1}<span class="shrink-0 text-muted-foreground"
							>{m.analytics_account_total({ count: network.accounts })}</span
						>{/if}
				</span>
			{/snippet}
		</DonutChart>
	{:else}
		<p class="max-w-prose text-sm text-muted-foreground">{m.analytics_audience_empty()}</p>
	{/if}
</div>
