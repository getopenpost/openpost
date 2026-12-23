<!-- The three totals of the period. The chosen one draws the chart below in its own colour. -->
<script lang="ts">
	import { StatCard } from '@openpost/ui/components/dither';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { dailyValues, measureColor, type AnalyticsMeasure } from '#lib/analytics-chart.ts';
	import type { components } from '#lib/api/types.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';

	let {
		overview,
		measure = $bindable(),
		panelId,
		formatValue
	}: {
		overview: components['schemas']['Overview'];
		measure: AnalyticsMeasure;
		/** The chart these cards choose for. */
		panelId: string;
		formatValue: (value: number) => string;
	} = $props();

	const locale = getLocaleTag();
	const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
	const times = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
	const signed = (value: number, text: string) =>
		`${value > 0 ? '+' : value < 0 ? '−' : ''}${text}`;

	type Change = { delta: number; text: string; label?: string };

	/** The change against the period before, only when that period was measured. */
	function changeOf(key: AnalyticsMeasure): Change | null {
		if (key === 'followers') {
			const delta = overview.summary.followers.delta;
			return delta === undefined
				? null
				: {
						delta,
						text: signed(delta, formatValue(Math.abs(delta))),
						label: m.analytics_this_period()
					};
		}
		const totals = overview.period_totals?.[key];
		if (!totals?.previous || totals.previous <= 0) return null;
		const ratio = totals.value / totals.previous;
		const label = m.analytics_vs_period_before();
		if (ratio >= 3)
			return {
				delta: 1,
				text: m.analytics_change_times_short({ times: times.format(ratio) }),
				label
			};
		const share = Math.abs(ratio - 1) < 0.005 ? 0 : ratio - 1;
		return { delta: share, text: signed(share, percent.format(Math.abs(share))), label };
	}

	const cards = $derived(
		(
			[
				['visibility', m.analytics_views(), 'eye'],
				['engagement', m.analytics_summary_engagement(), 'favorite'],
				['followers', m.analytics_summary_followers(), 'users']
			] as const
		).map(([key, label, icon]) => {
			const summary = overview.summary[key];
			const measured =
				key === 'followers' ? summary.measured > 0 : (overview.trends[key]?.length ?? 0) > 0;
			const gained = key === 'followers' ? undefined : overview.period_totals?.[key];
			return {
				key,
				label,
				icon,
				value: measured ? (gained?.value ?? summary.value) : null,
				change: measured ? changeOf(key) : { delta: 0, text: m.analytics_not_reported() },
				trend: dailyValues(key, overview.trends, overview.follower_series, String).map(
					({ value }) => value
				)
			};
		})
	);

	// Bluesky reports no views. Start such a selection on a number it does have.
	$effect(() => {
		if (cards.find(({ key }) => key === measure)?.value !== null) return;
		const reported = cards.find(({ value }) => value !== null);
		if (reported) measure = reported.key;
	});

	let list = $state<HTMLDivElement>();
	function onkeydown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
		const usable = cards.filter(({ value }) => value !== null);
		const at = usable.findIndex(({ key }) => key === measure);
		if (at < 0) return;
		const forward = getComputedStyle(event.currentTarget).direction !== 'rtl';
		const step =
			event.key === 'ArrowDown' || event.key === (forward ? 'ArrowRight' : 'ArrowLeft')
				? 1
				: event.key === 'ArrowUp' || event.key === (forward ? 'ArrowLeft' : 'ArrowRight')
					? -1
					: 0;
		const next =
			event.key === 'Home'
				? usable[0]
				: event.key === 'End'
					? usable.at(-1)
					: step
						? usable[(at + step + usable.length) % usable.length]
						: undefined;
		if (!next) return;
		event.preventDefault();
		measure = next.key;
		list?.querySelector<HTMLElement>(`#analytics-tab-${next.key}`)?.focus();
	}
</script>

<div
	bind:this={list}
	class="grid grid-cols-3 gap-2 sm:gap-4"
	role="tablist"
	aria-label={m.analytics_chart_metric_label()}
	data-testid="analytics-summary"
>
	{#each cards as card (card.key)}
		<StatCard
			label={card.label}
			value={card.value === null ? '-' : formatValue(card.value)}
			delta={card.change?.delta}
			deltaText={card.change?.text}
			deltaLabel={card.change?.label}
			trend={card.trend}
			color={measureColor[card.key]}
			testId="analytics-tile-{card.key}"
			onclick={() => (measure = card.key)}
			tab={{
				id: `analytics-tab-${card.key}`,
				'aria-selected': card.key === measure,
				'aria-controls': panelId,
				tabindex: card.key === measure ? 0 : -1,
				disabled: card.value === null && card.key !== measure,
				onkeydown
			}}
		>
			{#snippet icon()}<ThemeIcon role={card.icon} class="size-4" />{/snippet}
		</StatCard>
	{/each}
</div>
