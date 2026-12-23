<!-- One measure over the period, in total or split by network, with the posts behind any day. -->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { ChartContext } from '@openpost/ui/components/dither';
	import {
		measureColor,
		moversOf,
		networkChart,
		postsByDay,
		type AnalyticsMeasure,
		type DailyValue,
		type Mover
	} from '#lib/analytics-chart.ts';
	import type { components } from '#lib/api/types.js';
	import AnalyticsChartShare from '#lib/components/analytics-chart-share.svelte';
	import AnalyticsPerformanceChart from '#lib/components/analytics-performance-chart.svelte';
	import FilterSwitch from '#lib/components/filter-switch.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import PostPicture from './post-picture.svelte';

	let {
		overview,
		days,
		values,
		measure,
		label,
		timezone,
		range,
		filename,
		coverage,
		formatValue
	}: {
		overview: components['schemas']['Overview'];
		days: DailyValue[];
		/** Each measured account's values on those days. */
		values: Map<string, number[]>;
		measure: AnalyticsMeasure;
		/** The measure's name. */
		label: string;
		timezone: string;
		/** The dates on the shared image. */
		range: string;
		filename: string;
		/** How many accounts the number covers, when it is not all of them. */
		coverage: string;
		formatValue: (value: number) => string;
	} = $props();

	const locale = getLocaleTag();
	const axisDate = new Intl.DateTimeFormat(locale, {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	});
	const fullDate = new Intl.DateTimeFormat(locale, {
		weekday: 'short',
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	});
	const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
	const at = (date: string) => new Date(`${date}T00:00:00Z`);

	const published = $derived(postsByDay(overview.posts ?? [], timezone));
	const postById = $derived(
		new Map((overview.posts ?? []).map((post) => [post.publication_id, post]))
	);
	const platformById = $derived(
		new Map([
			...(overview.performance ?? []).map((item) => [item.account_id, item.platform] as const),
			...(overview.accounts ?? []).map((account) => [account.id, account.platform] as const)
		])
	);

	let view = $state<'total' | 'network'>('total');
	let width = $state(0);
	/** Bars need a few pixels each. Long ranges join days into weeks, then months. */
	const step = $derived([1, 7, 30].find((size) => (width - 60) / (days.length / size) >= 5) ?? 90);
	const split = $derived(
		networkChart(
			measure,
			days,
			values,
			(id) => platformById.get(id),
			step,
			(from, to) => axisDate.formatRange(at(from), at(to)),
			m.analytics_other_networks()
		)
	);
	const canSplit = $derived(split.series.length > 1);
	const networks = $derived(view === 'network' && canSplit ? split : undefined);
	/** What one position on the chart stands for: a day, or a run of days. */
	const spots = $derived(
		networks
			? networks.bars.map(({ from, to, values: parts }) => ({
					from,
					to,
					value: parts.reduce((sum, value) => sum + value, 0),
					measured: days.some((day) => day.measured && day.date >= from && day.date <= to)
				}))
			: days.map(({ date, value, measured }) => ({ from: date, to: date, value, measured }))
	);

	let scrubbed = $state<number | null>(null);
	let pinnedDate = $state('');
	const pinned = $derived(
		pinnedDate ? spots.findIndex(({ from, to }) => from <= pinnedDate && pinnedDate <= to) : -1
	);
	const spot = $derived(spots[scrubbed ?? pinned]);
	/** At rest the page explains the tallest day, the first thing a reader asks about. */
	const bestDate = $derived(
		(overview.trends[measure] ?? []).reduce<{ date: string; value: number } | null>(
			(best, point) => (point.value > (best?.value ?? 0) ? point : best),
			null
		)?.date ?? ''
	);
	const explained = $derived(spot ?? (bestDate ? { from: bestDate, to: bestDate } : undefined));
	const movers = $derived(
		explained ? moversOf(measure, overview.trends, explained.from, explained.to) : []
	);
	const total = $derived(movers.reduce((sum, mover) => sum + mover.value, 0));
	const when = (from: string, to: string, format = axisDate) =>
		from === to ? format.format(at(from)) : axisDate.formatRange(at(from), at(to));

	// Lifting a finger ends the scrub, so touch keeps the day it chose. A mouse keeps it on click.
	let touching = false;
	function onscrub(index: number | null) {
		if (index === null && touching && scrubbed !== null) pinnedDate = spots[scrubbed]?.from ?? '';
		scrubbed = index;
	}
	function pin() {
		const date = scrubbed === null ? '' : (spots[scrubbed]?.from ?? '');
		if (date) pinnedDate = pinned === scrubbed && !touching ? '' : date;
	}
	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') pinnedDate = '';
		const id = movers[0]?.publicationId;
		// Enter on the legend keeps a network lit. Only the plot opens the day's post.
		if (event.key !== 'Enter' || !spot || !id || event.target instanceof HTMLButtonElement) return;
		event.preventDefault();
		void goto(resolve('/publications/[id]', { id }));
	}
	function postsIn(from: string, to: string) {
		if (from === to) return published.get(from)?.length ?? 0;
		let count = 0;
		for (const [date, posts] of published) if (date >= from && date <= to) count += posts.length;
		return count;
	}

	function detail(mover: Mover) {
		const post = postById.get(mover.publicationId);
		const networks = mover.platforms.map(getPlatformName).join(', ');
		if (!post) return networks;
		const date = new Intl.DateTimeFormat(locale, {
			month: 'short',
			day: 'numeric',
			timeZone: timezone
		}).format(new Date(post.published_at));
		return `${networks} · ${m.analytics_published_on({ date })}`;
	}
</script>

{#snippet marks({ xAt, plot }: ChartContext)}
	{#if pinned >= 0 && scrubbed === null}
		{@const x = Math.round(xAt(pinned)) + 0.5}
		<line x1={x} x2={x} y1={plot.top} y2={plot.bottom} class="pinned" />
	{/if}
	{#each spots as { from, to }, index (from)}
		{@const posts = postsIn(from, to)}
		{#if posts}
			<g
				class={['mark', index === (scrubbed ?? pinned) && 'mark-on']}
				transform="translate({xAt(index)} {plot.bottom})"
			>
				<circle r={posts > 1 ? 4.5 : 3.5} />
			</g>
		{/if}
	{/each}
{/snippet}

{#snippet moverBody(mover: Mover)}
	{@const post = postById.get(mover.publicationId)}
	{#if post?.media_id}
		<PostPicture {post} class="size-11" />
	{:else}
		<span
			class="flex size-11 shrink-0 items-center justify-center rounded-md bg-muted/60 text-muted-foreground"
			aria-hidden="true"
		>
			{#if mover.platforms[0]}<PlatformIcon platform={mover.platforms[0]} class="size-4" />{/if}
		</span>
	{/if}
	<span class="min-w-0 flex-1">
		<span class="block truncate text-sm font-medium" dir="auto"
			>{measure === 'followers'
				? formatSocialAccountName(mover.label, mover.platforms[0] ?? '')
				: post?.title || mover.label || m.common_untitled_post()}</span
		>
		<span class="block truncate text-xs text-muted-foreground">{detail(mover)}</span>
	</span>
	<span class="shrink-0 text-end text-sm tabular-nums">
		<span class="block font-medium">+{formatValue(mover.value)}</span>
		{#if total > 0 && mover.value <= total}
			<span class="block text-xs text-muted-foreground"
				>{percent.format(mover.value / total)}<span class="sr-only">
					{m.analytics_share_of_total({ share: '' })}</span
				></span
			>
		{/if}
	</span>
{/snippet}

<section aria-labelledby="analytics-chart-heading" style:--measure={measureColor[measure]}>
	<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
		<div
			class="flex min-w-0 basis-full flex-wrap items-baseline gap-x-2.5 sm:min-h-8 sm:flex-1 sm:basis-0 sm:items-center"
		>
			<SectionHeading id="analytics-chart-heading">{label}</SectionHeading>
			<p class="text-sm text-muted-foreground" data-testid="analytics-readout">
				{#if spot}
					<span class="font-medium text-foreground tabular-nums"
						>{spot.measured || measure === 'followers' ? formatValue(spot.value) : '-'}</span
					>
					{when(spot.from, spot.to, fullDate)}
				{:else if coverage}
					<a href="#analytics-networks" class="hover:text-foreground hover:underline">{coverage}</a>
				{/if}
			</p>
		</div>
		{#if canSplit}
			<FilterSwitch
				label={m.analytics_split_label()}
				testId="analytics-split"
				value={view}
				options={[
					{ value: 'total', label: m.analytics_split_total() },
					{ value: 'network', label: m.analytics_by_network() }
				]}
				onchange={(value) => (view = value)}
			/>
		{/if}
		{#if days.length > 1}
			<AnalyticsChartShare
				{days}
				{networks}
				title={label}
				color={measureColor[measure]}
				value={formatValue(
					measure === 'followers'
						? (days.at(-1)?.value ?? 0)
						: days.reduce((sum, day) => sum + day.value, 0)
				)}
				{range}
				{filename}
				{formatValue}
			/>
		{/if}
	</div>

	<!-- The chart inside is the focusable control. This wrapper only keeps the day it chose. -->
	<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
	<div
		class="mt-3 min-w-0"
		data-testid="analytics-performance-chart"
		bind:clientWidth={width}
		onpointerdowncapture={(event) => (touching = event.pointerType !== 'mouse')}
		onclick={pin}
		{onkeydown}
	>
		{#if days.length > 1}
			<AnalyticsPerformanceChart
				{days}
				{networks}
				{label}
				color={measureColor[measure]}
				{formatValue}
				height={width < 640 ? 210 : 280}
				overlay={marks}
				{onscrub}
			/>
		{:else}
			<p class="py-16 text-center text-sm text-muted-foreground">
				{m.analytics_no_daily_changes()}
			</p>
		{/if}
	</div>

	{#if days.length > 1}
		<!-- Two rows' height is reserved, so nothing below moves while scrubbing. -->
		<div class="movers mt-3" data-testid="analytics-movers">
			<h2 class="text-xs text-muted-foreground">
				{#if spot}
					{m.analytics_behind_day({ date: when(spot.from, spot.to) })}
				{:else if explained}
					{m.analytics_behind_best_day({ date: when(explained.from, explained.to) })}
				{/if}
			</h2>
			<ul class="mt-1 grid gap-x-8 sm:grid-cols-2">
				{#each movers.slice(0, 2) as mover (mover.key)}
					<li class="min-w-0">
						{#if mover.publicationId}
							<a
								href={resolve('/publications/[id]', { id: mover.publicationId })}
								class="mover hover:bg-muted/60"
							>
								{@render moverBody(mover)}
							</a>
						{:else}
							<div class="mover">{@render moverBody(mover)}</div>
						{/if}
					</li>
				{:else}
					<li class="flex h-15 items-center text-sm text-muted-foreground">
						{m.analytics_day_unmeasured()}
					</li>
				{/each}
			</ul>
		</div>
	{/if}
</section>

<style>
	.mover {
		display: flex;
		min-width: 0;
		align-items: center;
		gap: 0.75rem;
		margin-inline: -0.5rem;
		padding: 0.5rem;
		border-radius: 0.5rem;
	}
	.mover:focus-visible {
		outline: 2px solid var(--ring);
	}
	.movers {
		min-height: 9rem;
	}
	@media (min-width: 40rem) {
		.movers {
			min-height: 5.25rem;
		}
	}
	.mark circle {
		fill: var(--background);
		stroke: var(--measure);
		stroke-width: 1.5;
	}
	.mark-on circle {
		fill: var(--measure);
		stroke: var(--background);
	}
	.pinned {
		stroke: var(--measure);
		stroke-width: 1.5;
	}
</style>
