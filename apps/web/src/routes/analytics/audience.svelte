<!-- Where the followers are. Shown only when there is more than one network to divide them between. -->
<script lang="ts">
	import { DonutChart, type DonutSlice } from '@openpost/ui/components/dither';
	import { signedValue, type audienceByNetwork } from '#lib/analytics-chart.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		networks,
		formatValue
	}: {
		networks: ReturnType<typeof audienceByNetwork>;
		formatValue: (value: number) => string;
	} = $props();

	const slices = $derived(
		networks.map(({ platform, label, color, followers, gained, accounts }) => ({
			key: platform || 'other',
			platform,
			accounts,
			gained,
			label,
			color,
			value: followers
		}))
	);
</script>

<section class="panel" aria-labelledby="analytics-audience-heading">
	<SectionHeading id="analytics-audience-heading"
		>{m.analytics_audience_by_network()}</SectionHeading
	>
	<div class="flex flex-1 items-center">
		<DonutChart
			data={slices}
			label={m.analytics_summary_followers()}
			size={248}
			format={formatValue}
			locale={getLocaleTag()}
			class="w-full"
			testId="analytics-composition-chart"
		>
			{#snippet legendLabel(_: DonutSlice, index: number)}
				{@const slice = slices[index]!}
				<span class="flex min-w-0 items-center gap-2">
					{#if slice.platform}<PlatformIcon
							platform={slice.platform}
							class="size-4 shrink-0"
						/>{/if}
					<span class="truncate">{slice.label}</span>
					{#if slice.accounts > 1}<span class="shrink-0 text-xs text-muted-foreground"
							>{m.analytics_account_total({ count: slice.accounts })}</span
						>{/if}
					{#if slice.gained}<span class="shrink-0 text-xs text-muted-foreground tabular-nums"
							>{signedValue(slice.gained, formatValue)}</span
						>{/if}
				</span>
			{/snippet}
		</DonutChart>
	</div>
</section>
