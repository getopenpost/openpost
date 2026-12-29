<script lang="ts">
	import { BarChart } from '@openpost/ui/components/dither';
	import { Button } from '@openpost/ui/components/button';
	import { resolveAppPath } from '#lib/app-path.ts';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { TrackedLinkReport } from '#lib/query/tracked-links.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { clientMark, hasMarks } from './client-marks.ts';
	import { formatClicks } from './format.ts';
	import SiteIcon from './site-icon.svelte';
	import {
		breakdownLabel,
		breakdownRows,
		CLICKS_COLOR,
		dimensionLabel,
		type BreakdownDimension
	} from './report-labels.ts';
	import { formatRatio } from '#lib/format-number.ts';

	let { dimension, report }: { dimension: BreakdownDimension; report: TrackedLinkReport } =
		$props();
	const uid = $props.id();
	const limit = 5;
	let expanded = $state(false);
	const rows = $derived(breakdownRows(report, dimension));
	const byId = $derived(
		dimension === 'link' ? new Map(report.links.map((link) => [link.id, link])) : undefined
	);
	const title = $derived(dimensionLabel(dimension));

	// Missing hours in a sparse rollup have no clicks. Keep midnight through 23:00 in order.
	const hourly = $derived.by(() => {
		const counts = new Map(rows.map((row) => [Number(row.label), row.clicks]));
		return Array.from({ length: 24 }, (_, hour) => ({
			label: breakdownLabel('hour', String(hour)),
			clicks: counts.get(hour) ?? 0
		}));
	});

	function flag(code: string) {
		return /^[A-Z]{2}$/.test(code)
			? String.fromCodePoint(...[...code].map((letter) => letter.charCodeAt(0) + 127397))
			: '';
	}
</script>

<section class="min-w-0 border-t pt-3" aria-labelledby={uid}>
	<div class="mb-2 flex items-center justify-between gap-2">
		<SectionHeading id={uid} level={3}>{title}</SectionHeading>
		{#if dimension === 'hour' && workspaceCtx.settingsReady}
			<span class="text-end text-xs wrap-anywhere text-muted-foreground">
				{workspaceCtx.settings.timezone || 'UTC'}
			</span>
		{:else if dimension !== 'hour'}
			<span class="text-xs text-muted-foreground">{m.common_clicks()}</span>
		{/if}
	</div>
	{#if dimension === 'hour'}
		<BarChart
			data={hourly}
			x="label"
			series={[{ label: m.common_clicks(), value: 'clicks', color: CLICKS_COLOR }]}
			highlight="none"
			height={154}
			format={formatClicks}
			locale={getLocaleTag()}
			ariaLabel={title}
		/>
	{:else}
		<ol class="space-y-1">
			{#each expanded ? rows : rows.slice(0, limit) as row (row.label)}
				{@const link = byId?.get(row.label)}
				{@const label = breakdownLabel(dimension, row.label, link)}
				{@const share = report.clicks > 0 ? row.clicks / report.clicks : 0}
				<li class="relative flex min-h-9 items-center gap-2 rounded-sm px-2.5 text-sm">
					<span
						class="absolute inset-y-0 start-0 rounded-sm"
						style:background={`color-mix(in oklab, ${CLICKS_COLOR} 13%, transparent)`}
						style:width={Math.min(100, share * 100) + '%'}
						aria-hidden="true"
					></span>
					{#if hasMarks(dimension)}
						{@const mark = clientMark(dimension, row.label)}
						<span
							class="relative flex w-4 shrink-0 justify-center text-muted-foreground"
							aria-hidden="true"
						>
							{#if dimension === 'country'}
								{flag(row.label)}
							{:else if mark}
								<svg class="size-4" viewBox="0 0 24 24">
									<!-- eslint-disable-next-line svelte/no-at-html-tags -- static marks from client-marks.ts -->
									{@html mark}
								</svg>
							{/if}
						</span>
					{/if}
					{#if link}
						<span class="relative flex"><SiteIcon {link} size="sm" /></span>
						<a
							class="relative min-w-0 flex-1 truncate font-medium underline-offset-4 hover:underline"
							href={resolveAppPath('/analytics/links/' + link.id)}
						>
							{#if link.title}<TruncatedText text={link.title} />{/if}
							<TruncatedText
								text={label}
								class={link.title ? 'text-xs text-muted-foreground' : ''}
							/>
						</a>
					{:else}
						<TruncatedText class="relative flex-1" text={label} />
					{/if}
					<span class="relative font-semibold tabular-nums">{formatClicks(row.clicks)}</span>
					<span class="relative min-w-[6ch] text-end text-xs text-muted-foreground tabular-nums">
						{formatRatio(share, { digits: 1 })}
					</span>
				</li>
			{/each}
		</ol>
		{#if rows.length > limit}
			<Button
				variant="ghost"
				size="sm"
				class="mt-1"
				aria-expanded={expanded}
				onclick={() => (expanded = !expanded)}
			>
				{expanded ? m.links_show_less() : m.common_show_more()}
				<span class="sr-only">{title}</span>
			</Button>
		{/if}
	{/if}
</section>
