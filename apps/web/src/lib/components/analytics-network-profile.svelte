<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { networkSwatch } from '#lib/network-colors.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import AppSelect from '#lib/components/app-select.svelte';

	type Performance = components['schemas']['AccountPerformance'];
	let {
		items,
		formatValue
	}: {
		items: Performance[];
		formatValue: (value: number) => string;
	} = $props();

	type Totals = {
		platform: string;
		visibility: number | null;
		engagement: number | null;
		followers: number | null;
		growth: number | null;
		posts: number;
		/** Rate inputs only from accounts that measured both, so disjoint accounts cannot pair up. */
		rateEngagement: number;
		rateVisibility: number;
	};

	const add = (total: number | null, value: number) => (total ?? 0) + value;

	// Accounts on the same network add up; unmeasured metrics stay unmeasured instead of zero.
	const networks = $derived.by(() => {
		const byPlatform = new Map<string, Totals>();
		for (const item of items) {
			const current = byPlatform.get(item.platform) ?? {
				platform: item.platform,
				visibility: null,
				engagement: null,
				followers: null,
				growth: null,
				posts: 0,
				rateEngagement: 0,
				rateVisibility: 0
			};
			if (item.visibility.measured > 0)
				current.visibility = add(current.visibility, item.visibility.value);
			if (item.engagement.measured > 0)
				current.engagement = add(current.engagement, item.engagement.value);
			if (item.followers != null) current.followers = add(current.followers, item.followers);
			if (item.follower_delta != null) current.growth = add(current.growth, item.follower_delta);
			if (item.visibility.measured > 0 && item.engagement.measured > 0) {
				current.rateVisibility += item.visibility.value;
				current.rateEngagement += item.engagement.value;
			}
			current.posts += item.publication_count;
			byPlatform.set(item.platform, current);
		}
		return [...byPlatform.values()];
	});

	const percent = $derived(
		new Intl.NumberFormat(getLocaleTag(), { maximumFractionDigits: 1, style: 'percent' })
	);
	const signed = (value: number) =>
		value > 0 ? `+${formatValue(value)}` : value < 0 ? `−${formatValue(-value)}` : formatValue(0);

	const measures = $derived([
		{
			key: 'visibility',
			label: m.analytics_visibility(),
			read: (n: Totals) => n.visibility,
			text: formatValue
		},
		{
			key: 'engagement',
			label: m.analytics_summary_engagement(),
			read: (n: Totals) => n.engagement,
			text: formatValue
		},
		{
			key: 'rate',
			label: m.analytics_engagement_rate(),
			read: (n: Totals) => (n.rateVisibility > 0 ? n.rateEngagement / n.rateVisibility : null),
			text: (value: number) => percent.format(value)
		},
		{
			key: 'followers',
			label: m.analytics_summary_followers(),
			read: (n: Totals) => n.followers,
			text: formatValue
		},
		{
			key: 'growth',
			label: m.analytics_follower_growth(),
			read: (n: Totals) => n.growth,
			text: signed
		},
		{ key: 'posts', label: m.common_posts(), read: (n: Totals) => n.posts, text: formatValue }
	]);

	let metric = $state('visibility');
	const measure = $derived(measures.find((item) => item.key === metric) ?? measures[0]);

	// One measure at a time, ranked, so every network keeps its full name at any card width.
	// Missing values sink below measured ones; bars scale to the largest magnitude.
	const rows = $derived.by(() => {
		const read = networks.map((network) => ({ network, value: measure.read(network) }));
		const scale = Math.max(0, ...read.map(({ value }) => Math.abs(value ?? 0)));
		return read
			.toSorted((left, right) => {
				if (left.value === null || right.value === null)
					return left.value === null ? (right.value === null ? 0 : 1) : -1;
				return right.value - left.value;
			})
			.map(({ network, value }) => ({
				platform: network.platform,
				name: getPlatformName(network.platform),
				value,
				text: value === null ? m.analytics_no_measurement() : measure.text(value),
				// A non-zero value always shows a sliver, so it never reads as missing.
				width: value && scale > 0 ? Math.max(2, (Math.abs(value) / scale) * 100) : 0,
				leads: value !== null && value > 0 && Math.abs(value) === scale
			}));
	});
</script>

{#if networks.length >= 2}
	<div class="flex min-w-0 flex-col gap-3" data-testid="analytics-network-profile">
		<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
			<p class="min-w-0 text-sm text-muted-foreground">
				{m.analytics_network_profile_description()}
			</p>
			<AppSelect
				bind:value={metric}
				options={measures.map((item) => ({ value: item.key, label: item.label }))}
				ariaLabel={m.common_sort_by()}
				class="h-8 w-auto max-w-full min-w-0 text-xs"
			/>
		</div>
		<ol class="flex flex-col" aria-label={measure.label}>
			{#each rows as row (row.platform)}
				<li class="flex flex-col gap-1.5 border-t border-border/60 py-2.5 first:border-t-0">
					<div class="flex min-w-0 items-center gap-2 text-sm">
						<!-- YouTube has no glyph; the fixed slot keeps every name aligned. -->
						<span class="flex size-3.5 shrink-0 items-center justify-center" aria-hidden="true">
							<PlatformIcon platform={row.platform} class="size-3.5" />
						</span>
						<span class="min-w-0 flex-1 break-words">{row.name}</span>
						<span
							class={[
								'shrink-0 tabular-nums',
								row.value === null
									? 'text-xs text-muted-foreground'
									: row.leads
										? 'font-medium text-foreground'
										: row.value < 0
											? 'text-destructive'
											: 'text-foreground/80'
							]}>{row.text}</span
						>
					</div>
					<span class="block h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
						<span
							class="block h-full rounded-full"
							style:width="{row.width}%"
							style:background-color={row.value !== null && row.value < 0
								? 'var(--destructive)'
								: networkSwatch(row.platform)}
						></span>
					</span>
				</li>
			{/each}
		</ol>
	</div>
{/if}
