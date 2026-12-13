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
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { TrackedLinkReport } from '#lib/query/tracked-links.ts';
	import { writeCSV } from './csv.ts';
	import { formatClicks, formatDay, formatMoment } from './format.ts';
	import {
		BREAKDOWN_DIMENSIONS,
		breakdownLabel,
		breakdownRows,
		dimensionLabel,
		type BreakdownDimension
	} from './report-labels.ts';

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
	let chosen = $state<BreakdownDimension>();

	const dimensions = $derived(
		BREAKDOWN_DIMENSIONS.filter((dimension) => {
			const count = report?.breakdowns.filter((item) => item.dimension === dimension).length ?? 0;
			// Ranking links says nothing on the page of a single link.
			return dimension === 'link' ? count > 1 : count > 0;
		})
	);
	const dimension = $derived(
		chosen && dimensions.includes(chosen) ? chosen : (dimensions[0] ?? 'referrer')
	);
	const rows = $derived(report ? breakdownRows(report, dimension) : []);
	const peak = $derived(Math.max(1, ...rows.map((row) => row.clicks)));
	const updated = $derived(report ? formatMoment(report.updated_at) : '');
	// A partial zero means "not counted yet", never "nobody clicked".
	const total = $derived(
		!report || !attributable || (report.partial && report.clicks === 0)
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

<section class="space-y-6" aria-labelledby={`${uid}-clicks`} data-testid="click-report">
	<div class="flex flex-wrap items-end justify-between gap-3">
		<div>
			<SectionHeading id={`${uid}-clicks`}>{m.links_tracked_clicks()}</SectionHeading>
			<p class="mt-1 text-3xl font-semibold tabular-nums" aria-live="polite">{total}</p>
		</div>
		<div class="flex items-center gap-2">
			<AppSelect
				class="w-32"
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
				disabled={!report?.daily.length}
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

	{#if !report}
		{#if !error}<Skeleton class="h-56 w-full rounded-md" />{/if}
	{:else}
		{#if report.daily.some((item) => item.clicks > 0)}
			{#if days > 30}
				<AreaChart
					data={report.daily}
					x={(item) => formatDay(item.day)}
					series={[{ label: m.common_clicks(), value: 'clicks', color: 'ink' }]}
					height={220}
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
					height={220}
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
			<div>
				<div class="mb-3 flex items-center justify-between gap-3">
					<SectionHeading level={3}>{m.links_breakdown()}</SectionHeading>
					<AppSelect
						class="w-44"
						value={dimension}
						options={dimensions.map((value) => ({ value, label: dimensionLabel(value) }))}
						ariaLabel={m.links_breakdown()}
						onValueChange={(value) => (chosen = value as BreakdownDimension)}
					/>
				</div>
				<ol class="space-y-1">
					{#each rows.slice(0, dimension === 'hour' ? 24 : 12) as row (row.label)}
						{@const label = breakdownLabel(dimension, row.label, report.links)}
						{@const link =
							dimension === 'link' ? report.links.find((item) => item.id === row.label) : undefined}
						<li class="relative flex min-h-9 items-center gap-3 overflow-hidden rounded-sm px-2.5">
							<span
								class="absolute inset-y-0 start-0 rounded-sm bg-primary/12"
								style:width={`${(row.clicks / peak) * 100}%`}
								aria-hidden="true"
							></span>
							{#if link}
								<a
									class="relative min-w-0 flex-1 truncate text-sm hover:underline"
									href={resolveAppPath(`/analytics/links/${link.id}`)}><bdi>{label}</bdi></a
								>
							{:else}
								<span class="relative min-w-0 flex-1 truncate text-sm"><bdi>{label}</bdi></span>
							{/if}
							<span class="relative text-sm font-medium tabular-nums"
								>{formatClicks(row.clicks)}</span
							>
						</li>
					{/each}
				</ol>
			</div>
		{/if}
		{#if days > 30 && report.clicks > 0}
			<p class="text-sm text-muted-foreground">{m.links_breakdown_window()}</p>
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
