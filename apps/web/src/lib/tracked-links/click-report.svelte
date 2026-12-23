<!-- Trend and breakdowns for one link, one post or the whole Workspace. -->
<script lang="ts">
	import { AreaChart } from '@openpost/ui/components/dither';
	import { Button } from '@openpost/ui/components/button';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import Breakdown from './breakdown.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { TrackedLinkReport } from '#lib/query/tracked-links.ts';
	import { formatClicks, formatDay, formatMoment } from './format.ts';
	import ReportControls from './report-controls.svelte';
	import {
		BREAKDOWN_DIMENSIONS,
		CLICKS_COLOR,
		isInformative,
		type ReportDays
	} from './report-labels.ts';

	interface Props {
		report?: TrackedLinkReport;
		days: ReportDays;
		ondays: (days: ReportDays) => void;
		error?: unknown;
		onretry: () => void;
		/** Names the downloaded file. */
		filename: string;
		/** False when no measured link belongs to this view alone, so a total would mislead. */
		attributable?: boolean;
		/** False when the page header already holds the period and the download. */
		controls?: boolean;
	}

	let {
		report,
		days,
		ondays,
		error,
		onretry,
		filename,
		attributable = true,
		controls = true
	}: Props = $props();

	const uid = $props.id();
	const dimensions = $derived(
		BREAKDOWN_DIMENSIONS.filter((dimension) => (report ? isInformative(report, dimension) : false))
	);
	const best = $derived(
		report?.daily.reduce<(typeof report.daily)[number] | undefined>(
			(top, day) => (!top || day.clicks > top.clicks ? day : top),
			undefined
		)
	);
	const percent = new Intl.NumberFormat(getLocaleTag(), {
		style: 'percent',
		maximumFractionDigits: 0
	});
	const average = $derived(new Intl.NumberFormat(getLocaleTag(), { maximumFractionDigits: 1 }));
	const updated = $derived(report ? formatMoment(report.updated_at) : '');
	// A partial zero means "not counted yet", never "nobody clicked".
	const total = $derived(
		!report || report.days !== days || !attributable || (report.partial && report.clicks === 0)
			? '-'
			: formatClicks(report.clicks)
	);
	/** The change against the period before, only when that period was measured. */
	const change = $derived.by(() => {
		if (!report?.previous_clicks || report.partial || !attributable) return null;
		const ratio = report.clicks / report.previous_clicks;
		if (ratio >= 3)
			return { up: true, text: m.analytics_change_times_short({ times: average.format(ratio) }) };
		const share = Math.round((ratio - 1) * 100) / 100;
		if (share === 0) return { up: null, text: percent.format(0) };
		return {
			up: share > 0,
			text: `${share > 0 ? '+' : '−'}${percent.format(Math.abs(share))}`
		};
	});
	let width = $state(0);
</script>

<section
	class="@container space-y-4"
	aria-busy={report && report.days !== days}
	aria-labelledby={`${uid}-clicks`}
	data-testid="click-report"
>
	<div class="flex flex-wrap items-end gap-x-6 gap-y-3">
		<div>
			<SectionHeading id={`${uid}-clicks`}>{m.links_tracked_clicks()}</SectionHeading>
			<p class="mt-1 flex flex-wrap items-baseline gap-x-2.5">
				<span class="text-3xl font-semibold tabular-nums" aria-live="polite">{total}</span>
				{#if change && report?.days === days}
					<span class="text-xs text-muted-foreground">
						<span
							class={[
								'font-medium tabular-nums',
								change.up === true && 'text-success-foreground',
								change.up === false && 'text-destructive'
							]}>{change.text}</span
						>
						{m.analytics_vs_period_before()}
					</span>
				{/if}
			</p>
		</div>
		{#if report && report.days === days && attributable && best?.clicks && !report.partial}
			<dl
				class="order-last flex w-full flex-wrap items-end gap-x-5 gap-y-1 @2xl:order-none @2xl:w-auto"
			>
				<div>
					<dt class="text-xs text-muted-foreground @2xl:text-sm">{m.links_daily_average()}</dt>
					<dd class="text-base font-medium tabular-nums @2xl:mt-1 @2xl:text-xl">
						{report.clicks / report.days < 0.1
							? '<' + average.format(0.1)
							: average.format(report.clicks / report.days)}
					</dd>
				</div>
				<div>
					<dt class="text-xs text-muted-foreground @2xl:text-sm">{m.links_best_day()}</dt>
					<dd class="text-base font-medium tabular-nums @2xl:mt-1 @2xl:text-xl">
						{formatDay(best.day)}
						<span class="text-sm font-normal text-muted-foreground"
							>· {best.clicks === 1
								? m.links_one_click()
								: m.links_click_total({ count: formatClicks(best.clicks) })}</span
						>
					</dd>
				</div>
			</dl>
		{/if}
		{#if controls}
			<div class="ms-auto"><ReportControls {report} {days} {ondays} {filename} /></div>
		{/if}
	</div>

	{#if error}
		<InlineNotice tone="error" message={toUserMessage(error, m.links_report_failed())}>
			{#snippet actions()}
				<Button size="sm" variant="outline" onclick={onretry}>{m.common_retry()}</Button>
			{/snippet}
		</InlineNotice>
	{/if}

	{#if !report || report.days !== days}
		{#if !error}<Skeleton class="h-72 w-full rounded-md" />{/if}
	{:else}
		{#if report.daily.some((item) => item.clicks > 0)}
			<div bind:clientWidth={width}>
				<AreaChart
					data={report.daily}
					x={(item) => formatDay(item.day)}
					series={[{ label: m.common_clicks(), value: 'clicks', color: CLICKS_COLOR }]}
					height={width < 640 ? 210 : 280}
					format={formatClicks}
					locale={getLocaleTag()}
					ariaLabel={m.links_tracked_clicks()}
				/>
			</div>
		{:else if attributable}
			<p class="border-y py-12 text-center text-sm text-muted-foreground">
				{report.partial ? m.links_counting() : m.links_no_clicks()}
			</p>
		{/if}

		{#if dimensions.length}
			<div
				class="grid items-start gap-x-8 gap-y-5 @2xl:grid-cols-2"
				role="group"
				aria-label={m.links_breakdown()}
			>
				{#each dimensions as dimension (dimension)}
					<div class={dimension === 'hour' ? '@2xl:col-span-2' : undefined}>
						<Breakdown {dimension} {report} />
					</div>
				{/each}
			</div>
		{/if}
		{#if days > 30 && report.clicks > 0}
			<div class="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
				{m.links_breakdown_window()}
				<Button variant="outline" size="sm" onclick={() => ondays(30)}
					>{m.analytics_range_days({ days: 30 })}</Button
				>
			</div>
		{/if}

		<p class="text-xs text-muted-foreground">
			{[
				updated ? m.links_updated({ time: updated }) : '',
				report.partial ? m.links_partial() : '',
				m.links_method()
			]
				.filter(Boolean)
				.join(' · ')}
		</p>
	{/if}
</section>
