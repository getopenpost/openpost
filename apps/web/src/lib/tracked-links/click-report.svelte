<!-- Trend and breakdowns for one link, one post or the whole Workspace. -->
<script lang="ts">
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import { AreaChart, BarChart } from '@openpost/ui/components/dither';
	import { Button } from '@openpost/ui/components/button';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import AppSelect from '#lib/components/app-select.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import Breakdown from './breakdown.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { TrackedLinkReport } from '#lib/query/tracked-links.ts';
	import { writeCSV } from './csv.ts';
	import { formatClicks, formatDay, formatMoment } from './format.ts';
	import { BREAKDOWN_DIMENSIONS } from './report-labels.ts';

	interface Props {
		report?: TrackedLinkReport;
		days: number;
		ondays: (days: number) => void;
		error?: unknown;
		onretry: () => void;
		/** Names the downloaded file. */
		filename: string;
		/** False when no measured link belongs to this view alone, so a total would mislead. */
		attributable?: boolean;
	}

	let { report, days, ondays, error, onretry, filename, attributable = true }: Props = $props();

	const uid = $props.id();
	const dimensions = $derived(
		BREAKDOWN_DIMENSIONS.filter((dimension) =>
			report?.breakdowns.some((item) => item.dimension === dimension)
		)
	);
	const best = $derived(
		report?.daily.reduce<(typeof report.daily)[number] | undefined>(
			(top, day) => (!top || day.clicks > top.clicks ? day : top),
			undefined
		)
	);
	const average = $derived(new Intl.NumberFormat(getLocaleTag(), { maximumFractionDigits: 1 }));
	const updated = $derived(report ? formatMoment(report.updated_at) : '');
	// A partial zero means "not counted yet", never "nobody clicked".
	const total = $derived(
		!report || report.days !== days || !attributable || (report.partial && report.clicks === 0)
			? '-'
			: formatClicks(report.clicks)
	);
	const ranges = $derived([
		...[7, 30, 90].map((value) => ({
			value: String(value),
			label: m.analytics_range_days({ days: value })
		})),
		{ value: '365', label: m.analytics_range_year() }
	]);

	function exportReport() {
		if (!report) return;
		const urls = new Map(report.links.map((link) => [link.id, link.short_url]));
		const csv = writeCSV([
			['dimension', 'label', 'clicks'],
			...report.daily.map((item) => ['day', item.day, item.clicks]),
			...report.breakdowns.map((item) => [
				item.dimension,
				item.dimension === 'link' ? (urls.get(item.label) ?? item.label) : item.label,
				item.clicks
			])
		]);
		downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `${filename}-clicks.csv`);
	}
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
			<p class="mt-1 text-3xl font-semibold tabular-nums" aria-live="polite">{total}</p>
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
		<div class="ms-auto flex items-center gap-2">
			<AppSelect
				class="w-28 @sm:w-32"
				value={String(days)}
				options={ranges}
				ariaLabel={m.analytics_range_label()}
				onValueChange={(value) => ondays(Number(value))}
			/>
			<Button
				variant="outline"
				size="icon"
				aria-label={m.settings_audit_export_csv()}
				title={m.settings_audit_export_csv()}
				disabled={!report?.daily.length || report.days !== days}
				onclick={exportReport}
			>
				<ThemeIcon role="download" class="size-4" />
			</Button>
		</div>
	</div>

	{#if error}
		<InlineNotice tone="error" message={toUserMessage(error, m.links_report_failed())}>
			{#snippet actions()}
				<Button size="sm" variant="outline" onclick={onretry}>{m.common_retry()}</Button>
			{/snippet}
		</InlineNotice>
	{/if}

	{#if !report || report.days !== days}
		{#if !error}<Skeleton class="h-56 w-full rounded-md" />{/if}
	{:else}
		{#if report.daily.some((item) => item.clicks > 0)}
			{#if days > 30}
				<AreaChart
					data={report.daily}
					x={(item) => formatDay(item.day)}
					series={[{ label: m.common_clicks(), value: 'clicks', color: 'ink' }]}
					height={192}
					format={formatClicks}
					locale={getLocaleTag()}
					ariaLabel={m.links_tracked_clicks()}
				/>
			{:else}
				<BarChart
					data={report.daily}
					x={(item) => formatDay(item.day)}
					series={[{ label: m.common_clicks(), value: 'clicks', color: 'ink' }]}
					highlight="none"
					height={192}
					format={formatClicks}
					locale={getLocaleTag()}
					ariaLabel={m.links_tracked_clicks()}
				/>
			{/if}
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
					<Breakdown {dimension} {report} />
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
