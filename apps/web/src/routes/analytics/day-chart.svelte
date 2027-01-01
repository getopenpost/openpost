<!-- One measure over the period by network, with the posts behind any day. -->
<script lang="ts">
	import { externalHref, openExternal } from '#lib/leave-app.ts';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { createQuery } from '@tanstack/svelte-query';
	import { analyticsTopPostsQueryOptions, type AnalyticsFilters } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import type { ChartContext } from '@openpost/ui/components/dither';
	import {
		accountMovers,
		measureColor,
		networkChart,
		networkReading,
		postKey,
		postMovers,
		postsByDay,
		type AnalyticsMeasure,
		type DailyValue,
		type Mover,
		type NetworkBar
	} from '#lib/analytics-chart.ts';
	import type { components } from '#lib/api/types.js';
	import AnalyticsChartShare from '#lib/components/analytics-chart-share.svelte';
	import AnalyticsPerformanceChart from '#lib/components/analytics-performance-chart.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import SectionLoading from '#lib/components/section-loading.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { analyticsQueryAPI } from '#lib/query/analytics.ts';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import PostPicture from './post-picture.svelte';
	import { formatDate } from '#lib/relative-time.ts';
	import { NO_VALUE, formatRatio } from '#lib/format-number.ts';

	let {
		workspaceId,
		period,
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
		workspaceId: string;
		/** What the chart covers, for the posts behind it. */
		period: Pick<AnalyticsFilters, 'days' | 'from' | 'to' | 'accountIds'>;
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
	const at = (date: string) => new Date(`${date}T00:00:00Z`);

	const published = $derived(postsByDay(overview.posts ?? [], timezone));
	const platformById = $derived(
		new Map([
			...(overview.performance ?? []).map((item) => [item.account_id, item.platform] as const),
			...(overview.accounts ?? []).map((account) => [account.id, account.platform] as const)
		])
	);

	let width = $state(0);
	/** Bars need a few pixels each. Long ranges join days into weeks, then months. */
	const step = $derived([1, 7, 30].find((size) => (width - 60) / (days.length / size) >= 5) ?? 90);
	const networks = $derived(
		networkChart(days, values, (id) => platformById.get(id), {
			step,
			formatRange: (from, to) => axisDate.formatRange(at(from), at(to)),
			otherLabel: m.analytics_other_networks(),
			whole: { label, color: measureColor[measure] }
		})
	);
	/** What one position on the chart stands for: a day, or a run of days. */
	const spots = $derived(
		networks.bars.map(({ from, to }) => {
			const within = days.filter(({ date }) => date >= from && date <= to);
			return {
				from,
				to,
				value: within.reduce((sum, day) => sum + day.value, 0),
				measured: within.some((day) => day.measured)
			};
		})
	);
	const since = (date: string) => m.analytics_since({ date: axisDate.format(at(date)) });
	/** The tooltip adds the day's total, and never calls a day without a reading zero. */
	function detail({ from, to, values: parts }: NetworkBar) {
		const named = networks.series.map(({ platform }) => platform);
		const spot = spots.find((candidate) => candidate.from === from);
		return {
			values: parts.map((value, index) => {
				if (!spot?.measured) return NO_VALUE;
				if (measure !== 'followers') return formatValue(value);
				const points = overview.trends.followers;
				const reading = networkReading(points, named[index]!, named, from, to);
				if (!reading) return NO_VALUE;
				return reading.since ? `${formatValue(value)} ${since(reading.since)}` : formatValue(value);
			}),
			total:
				parts.length > 1
					? {
							label: m.analytics_split_total(),
							value: spot?.measured ? formatValue(spot.value) : NO_VALUE
						}
					: undefined
		};
	}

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
	/** Read after the chart is on screen, for every bar at once, so scrubbing never waits. */
	const topPosts = createQuery(() => {
		const options = analyticsTopPostsQueryOptions(analyticsQueryAPI, workspaceId, {
			...period,
			measure: measure === 'engagement' ? 'engagement' : 'visibility',
			step
		});
		const wanted = measure !== 'followers' && days.length > 1 && width > 0;
		return { ...options, enabled: options.enabled && wanted };
	});
	const postById = $derived(
		new Map((topPosts.data?.posts ?? []).map((post) => [postKey(post), post]))
	);
	const span = $derived(
		spot
			? topPosts.data?.spans.find(({ from, to }) => from <= spot.from && spot.from <= to)
			: topPosts.data?.best_day
	);
	const movers = $derived(
		measure === 'followers'
			? explained
				? accountMovers(overview.trends.followers, explained.from, explained.to)
				: []
			: postMovers(span, postById)
	);
	const total = $derived(
		measure === 'followers'
			? movers.reduce((sum, mover) => sum + mover.value, 0)
			: (span?.gained ?? 0)
	);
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
		const { publicationId: id = '', externalUrl = '' } = movers[0] ?? {};
		// Enter on the legend keeps a network lit. Only the plot opens the day's post.
		if (
			event.key !== 'Enter' ||
			!spot ||
			!(id || externalUrl) ||
			event.target instanceof HTMLButtonElement
		)
			return;
		event.preventDefault();
		if (id) void goto(resolve('/publications/[id]', { id }));
		else openExternal(externalUrl);
	}
	function postsIn(from: string, to: string) {
		if (from === to) return published.get(from)?.length ?? 0;
		let count = 0;
		for (const [date, posts] of published) if (date >= from && date <= to) count += posts.length;
		return count;
	}

	function moverDetail(mover: Mover) {
		const post = postById.get(mover.key);
		const names = mover.platforms.map(getPlatformName).join(', ');
		if (mover.since) return `${names} · ${since(mover.since)}`;
		if (!post) return names;
		const date = formatDate(post.published_at, timezone);
		const line = `${names} · ${m.analytics_published_on({ date })}`;
		return post.external_post_id ? `${line} · ${m.external_posts_label()}` : line;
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
	{@const post = postById.get(mover.key)}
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
				: mover.label || m.common_untitled_post()}</span
		>
		<span class="block truncate text-xs text-muted-foreground">{moverDetail(mover)}</span>
	</span>
	<span class="shrink-0 text-end text-sm tabular-nums">
		<span class="block font-medium"
			>{measure === 'followers' ? '' : '+'}{formatValue(mover.value)}</span
		>
		{#if total > 0 && movers.every(({ value }) => value > 0)}
			<span class="block text-xs text-muted-foreground"
				>{formatRatio(mover.value / total)}<span class="sr-only">
					{m.analytics_share_of_total({ share: '' })}</span
				></span
			>
		{/if}
	</span>
{/snippet}

<section aria-labelledby="analytics-chart-heading" style:--measure={measureColor[measure]}>
	<div class="flex items-center justify-between gap-3">
		<div class="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-x-2.5">
			<SectionHeading id="analytics-chart-heading">{label}</SectionHeading>
			<p class="text-sm text-muted-foreground" data-testid="analytics-readout">
				{#if spot}
					<span class="font-medium text-foreground tabular-nums"
						>{spot.measured ? formatValue(spot.value) : NO_VALUE}</span
					>
					{when(spot.from, spot.to, fullDate)}
				{:else if coverage}
					<a href="#analytics-networks" class="hover:text-foreground hover:underline">{coverage}</a>
				{/if}
			</p>
		</div>
		{#if days.length > 1}
			<AnalyticsChartShare
				{networks}
				title={label}
				value={formatValue(days.reduce((sum, day) => sum + day.value, 0))}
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
				{networks}
				{label}
				{formatValue}
				{detail}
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
			{#if measure !== 'followers' && topPosts.isPending}
				<SectionLoading class="mt-1 gap-x-8 sm:grid-cols-2" height="h-15" />
			{:else if measure !== 'followers' && topPosts.isError && !topPosts.data}
				<InlineNotice
					class="mt-1"
					tone="error"
					message={toUserMessage(topPosts.error, m.day_posts_load_failed())}
				>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={() => void topPosts.refetch()}
							>{m.common_retry()}</Button
						>
					{/snippet}
				</InlineNotice>
			{:else}
				<ul class="mt-1 grid gap-x-8 sm:grid-cols-2">
					{#each movers.slice(0, 2) as mover (mover.key)}
						{@const externalUrl = externalHref(mover.externalUrl)}
						<li class="min-w-0">
							{#if mover.publicationId}
								<a
									href={resolve('/publications/[id]', { id: mover.publicationId })}
									class="mover hover:bg-muted/60"
								>
									{@render moverBody(mover)}
								</a>
							{:else if externalUrl}
								<a
									href={externalUrl}
									target="_blank"
									rel="noopener noreferrer"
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
			{/if}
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
