<!-- The period and the download of a click report, in the same place and shape as in Analytics. -->
<script lang="ts">
	import { downloadBlob } from '@openpost/editor-shared/download-blob';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import AnalyticsDateRange from '#lib/components/analytics-date-range.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { TrackedLinkReport } from '#lib/query/tracked-links.ts';
	import { writeCSV } from './csv.ts';
	import { REPORT_DAYS, type ReportDays } from './report-labels.ts';

	interface Props {
		report?: TrackedLinkReport;
		days: ReportDays;
		ondays: (days: ReportDays) => void;
		/** Names the downloaded file. */
		filename: string;
	}

	let { report, days, ondays, filename }: Props = $props();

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

<div class="flex items-center gap-2">
	<AnalyticsDateRange
		{days}
		only={REPORT_DAYS}
		onchange={(value) => {
			const chosen = REPORT_DAYS.find((option) => option === value);
			if (chosen) ondays(chosen);
		}}
	/>
	<Button
		variant="outline"
		size="icon"
		aria-label={m.settings_audit_export_csv()}
		disabled={!report?.daily.length || report.days !== days}
		onclick={exportReport}
	>
		<ThemeIcon role="download" class="size-4" />
	</Button>
</div>
