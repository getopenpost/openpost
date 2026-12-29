<!-- What each network is good at. A number a network never reported leaves the comparison. -->
<script lang="ts">
	import { RadarChart, type RadarSeries } from '@openpost/ui/components/dither';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { mergeProps } from 'bits-ui';
	import {
		comparableAxes,
		profileAxes,
		profileShares,
		signedValue,
		type NetworkProfile,
		type ProfileAxis
	} from '#lib/analytics-chart.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { networkColor, networkSwatch } from '#lib/network-colors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { formatRatio } from '#lib/format-number.ts';

	let {
		networks,
		formatValue
	}: {
		/** Networks with at least three measured axes, most complete and most seen first. */
		networks: NetworkProfile[];
		formatValue: (value: number) => string;
	} = $props();

	const labels = {
		visibility: m.analytics_views,
		engagement: m.analytics_summary_engagement,
		rate: m.analytics_engagement_rate,
		gained: m.analytics_followers_gained,
		growth: m.analytics_follower_growth
	} satisfies Record<ProfileAxis, () => string>;

	let picked = $state<string[]>([]);
	const chosen = $derived.by(() => {
		const known = picked.filter((platform) => networks.some((item) => item.platform === platform));
		const keys = known.length > 1 ? known : networks.slice(0, 3).map(({ platform }) => platform);
		// The network order stays, so choosing one never recolours or reorders the others.
		return networks.filter(({ platform }) => keys.includes(platform));
	});
	function toggle(platform: string) {
		const keys = chosen.map((network) => network.platform);
		if (!keys.includes(platform)) picked = [...keys.slice(-2), platform];
		else if (keys.length > 2) picked = keys.filter((key) => key !== platform);
	}

	const axes = $derived(comparableAxes(chosen));
	const names: string[] = $derived(axes.shared.map((axis) => labels[axis]()));
	function text(network: NetworkProfile, axis: ProfileAxis) {
		const value = network[axis] ?? 0;
		if (axis === 'rate') return formatRatio(value, { digits: 1 });
		if (axis === 'growth') return signedValue(value, (size) => formatRatio(size, { digits: 1 }));
		return axis === 'gained' ? signedValue(value, formatValue) : formatValue(value);
	}
	const series = $derived.by(() => {
		const shares = profileShares(chosen, axes.shared);
		return chosen.map((network, index): RadarSeries => ({
			label: getPlatformName(network.platform),
			color: networkColor(network.platform),
			values: shares[index]!,
			details: axes.shared.map((axis) => text(network, axis))
		}));
	});
	let pointed = $state('');
	const lit = $derived.by(() => {
		const index = chosen.findIndex(({ platform }) => platform === pointed);
		return index < 0 ? null : index;
	});
	const list = $derived(new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }));
</script>

<section
	class="panel"
	aria-labelledby="analytics-profile-heading"
	data-testid="analytics-network-profile"
>
	<SectionHeading id="analytics-profile-heading">{m.analytics_network_profile()}</SectionHeading>
	<div class="mt-3 flex flex-wrap gap-1.5" role="group" aria-label={m.analytics_profile_choose()}>
		{#each networks as { platform } (platform)}
			{@const on = chosen.some((network) => network.platform === platform)}
			{@const last = on && chosen.length < 3}
			<Tip label={m.analytics_profile_keep_two()} disabled={!last}>
				{#snippet trigger(props)}
					<button
						{...mergeProps(props, {
							onclick: () => toggle(platform),
							onpointerenter: () => (pointed = platform),
							onpointerleave: () => (pointed = ''),
							onfocus: () => (pointed = platform),
							onblur: () => (pointed = '')
						})}
						type="button"
						class="chip"
						aria-pressed={on}
						aria-disabled={last || undefined}
						style:--network={networkSwatch(platform)}
					>
						<span class="swatch" aria-hidden="true"></span>
						<PlatformIcon {platform} class="size-3.5 shrink-0" />
						{getPlatformName(platform)}
					</button>
				{/snippet}
			</Tip>
		{/each}
	</div>
	<div class="flex flex-1 flex-col items-center justify-center pt-2">
		{#if names.length >= 3 && series[0]}
			<RadarChart
				axes={names as [string, ...string[]]}
				series={series as [RadarSeries, ...RadarSeries[]]}
				max={1}
				size={440}
				legend={false}
				{lit}
				format={(value) => formatRatio(value, { digits: 1 })}
				locale={getLocaleTag()}
			/>
		{:else}
			<p class="py-16 text-center text-sm text-muted-foreground">{m.analytics_profile_too_few()}</p>
		{/if}
	</div>
	<p class="mt-3 text-xs text-muted-foreground">
		{#if axes.missing.length > 0 && axes.missing.length < profileAxes.length}
			{m.analytics_profile_left_out({
				measures: list.format(axes.missing.map((axis) => labels[axis]())),
				networks: list.format(axes.without.map(({ platform }) => getPlatformName(platform)))
			})}
		{:else}
			{m.analytics_profile_hint()}
		{/if}
	</p>
</section>

<style>
	.chip {
		display: inline-flex;
		min-height: 1.75rem;
		align-items: center;
		gap: 0.375rem;
		border: 1px solid var(--border);
		border-radius: 0.375rem;
		padding-inline: 0.5rem;
		color: var(--muted-foreground);
		font-size: 0.8125rem;
	}
	.chip[aria-pressed='true'] {
		border-color: color-mix(in oklab, var(--network) 55%, var(--border));
		color: var(--foreground);
	}
	.swatch {
		width: 0.5rem;
		height: 0.5rem;
		flex-shrink: 0;
		border: 1px solid var(--network);
		border-radius: 2px;
	}
	.chip[aria-pressed='true'] .swatch {
		background: var(--network);
	}
	.chip:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: 1px;
	}
	@media (hover: hover) {
		.chip:hover {
			color: var(--foreground);
		}
	}
	@media (pointer: coarse) {
		.chip {
			min-height: 2.75rem;
		}
	}
</style>
