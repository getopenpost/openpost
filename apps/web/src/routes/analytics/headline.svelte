<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { ChartContext } from '@openpost/ui/components/dither';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		dailyValues,
		measureColor,
		moversOf,
		postsByDay,
		type AnalyticsMeasure,
		type Mover
	} from '#lib/analytics-chart.ts';
	import type { components } from '#lib/api/types.js';
	import AnalyticsChartShare from '#lib/components/analytics-chart-share.svelte';
	import AnalyticsPerformanceChart from '#lib/components/analytics-performance-chart.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import PostPicture from './post-picture.svelte';

	let {
		overview,
		measure = $bindable(),
		timezone,
		range,
		filename,
		coverage,
		formatValue
	}: {
		overview: components['schemas']['Overview'];
		measure: AnalyticsMeasure;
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
	const times = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
	const at = (date: string) => new Date(`${date}T00:00:00Z`);

	const measures = $derived(
		(
			[
				['visibility', m.analytics_visibility(), overview.summary.visibility],
				['engagement', m.analytics_summary_engagement(), overview.summary.engagement],
				['followers', m.analytics_summary_followers(), overview.summary.followers]
			] as const
		).map(([key, label, summary]) => {
			const gained = key === 'followers' ? undefined : overview.period_totals?.[key];
			const measured =
				key === 'followers' ? summary.measured > 0 : (overview.trends[key]?.length ?? 0) > 0;
			return { key, label, value: measured ? (gained?.value ?? summary.value) : null };
		})
	);
	const current = $derived(measures.find(({ key }) => key === measure) ?? measures[0]!);
	const days = $derived(
		dailyValues(measure, overview.trends, overview.follower_series, (date) =>
			axisDate.format(at(date))
		)
	);
	const published = $derived(postsByDay(overview.posts ?? [], timezone));
	const postById = $derived(
		new Map((overview.posts ?? []).map((post) => [post.publication_id, post]))
	);

	let scrubbed = $state<number | null>(null);
	let pinnedDate = $state('');
	let width = $state(0);
	const pinned = $derived(pinnedDate ? days.findIndex(({ date }) => date === pinnedDate) : -1);
	const day = $derived(days[scrubbed ?? pinned]);
	/** At rest the page explains the tallest day, the first thing a reader asks about. */
	const bestDate = $derived(
		(overview.trends[measure] ?? []).reduce<{ date: string; value: number } | null>(
			(best, point) => (point.value > (best?.value ?? 0) ? point : best),
			null
		)?.date ?? ''
	);
	const explained = $derived(day?.date ?? bestDate);
	const movers = $derived(explained ? moversOf(measure, overview.trends, explained) : []);
	const total = $derived(movers.reduce((sum, mover) => sum + mover.value, 0));

	/** The change against the period before, only when that period was measured. */
	const change = $derived.by(() => {
		if (measure === 'followers') {
			const delta = overview.summary.followers.delta;
			if (delta === undefined) return null;
			const sign = delta > 0 ? '+' : delta < 0 ? '−' : '';
			return {
				direction: Math.sign(delta),
				text: m.analytics_followers_change({ change: sign + formatValue(Math.abs(delta)) })
			};
		}
		const totals = overview.period_totals?.[measure];
		if (!totals || current.value === null || !totals.previous || totals.previous <= 0) return null;
		const ratio = totals.value / totals.previous;
		const share = percent.format(Math.abs(ratio - 1));
		if (ratio >= 3)
			return {
				direction: 1,
				text: m.analytics_change_times({ times: times.format(ratio) })
			};
		if (Math.abs(ratio - 1) < 0.005) return { direction: 0, text: m.analytics_change_same() };
		return ratio > 1
			? { direction: 1, text: m.analytics_change_up({ change: share }) }
			: { direction: -1, text: m.analytics_change_down({ change: share }) };
	});

	// Bluesky reports no visibility. Start such a selection on a number it does have.
	$effect(() => {
		if (current.value !== null) return;
		const reported = measures.find(({ value }) => value !== null);
		if (reported) measure = reported.key;
	});

	// Lifting a finger ends the scrub, so touch keeps the day it chose. A mouse keeps it on click.
	let touching = false;
	function onscrub(index: number | null) {
		if (index === null && touching && scrubbed !== null) pinnedDate = days[scrubbed]?.date ?? '';
		scrubbed = index;
	}
	function pin() {
		const date = scrubbed === null ? '' : (days[scrubbed]?.date ?? '');
		if (date) pinnedDate = pinnedDate === date && !touching ? '' : date;
	}
	function onkeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') pinnedDate = '';
		const id = movers[0]?.publicationId;
		if (event.key !== 'Enter' || !day || !id) return;
		event.preventDefault();
		void goto(resolve('/publications/[id]', { id }));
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
	{#each days as { date }, index (date)}
		{@const posts = published.get(date)}
		{#if posts}
			<g
				class={['mark', index === (scrubbed ?? pinned) && 'mark-on']}
				transform="translate({xAt(index)} {plot.bottom})"
			>
				<circle r={posts.length > 1 ? 4.5 : 3.5} />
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

<section
	aria-label={current.label}
	style:--measure={measureColor[measure]}
	data-testid="analytics-summary"
>
	<div class="flex items-center justify-between gap-3 border-b border-border">
		<div
			class="-mb-px flex min-w-0 gap-4 overflow-x-auto sm:gap-7"
			role="group"
			aria-label={m.analytics_chart_metric_label()}
		>
			{#each measures as item (item.key)}
				<button
					type="button"
					class="measure"
					aria-pressed={item.key === measure}
					data-testid="analytics-tile-{item.key}"
					disabled={item.value === null && item.key !== measure}
					title={item.value === null
						? m.analytics_account_unreported({ measure: item.label.toLocaleLowerCase(locale) })
						: undefined}
					onclick={() => (measure = item.key)}
				>
					{item.label}
					<span class="value">{item.value === null ? '-' : formatValue(item.value)}</span>
				</button>
			{/each}
		</div>
	</div>

	<div class="mt-5 flex items-start justify-between gap-3">
		<div class="min-w-0">
			<p
				class="text-5xl leading-none font-semibold tracking-tight tabular-nums sm:text-6xl"
				data-testid="analytics-headline"
			>
				{day
					? day.measured || measure === 'followers'
						? formatValue(day.value)
						: '-'
					: current.value === null
						? '-'
						: formatValue(current.value)}
			</p>
			<p
				class="mt-2.5 flex min-h-5 flex-wrap items-center gap-x-2 text-sm text-muted-foreground [@media(pointer:coarse)]:min-h-11"
			>
				{#if day}
					<span class="text-foreground">{fullDate.format(at(day.date))}</span>
					{#if !day.measured}<span>{m.analytics_day_unmeasured()}</span>{/if}
				{:else}
					{#if change}
						<span class="inline-flex items-center gap-1.5 text-foreground">
							{#if change.direction}
								<svg
									viewBox="0 0 8 7"
									class={[
										'h-1.5 w-2',
										change.direction > 0 ? 'text-success-foreground' : 'rotate-180 text-destructive'
									]}
									aria-hidden="true"><path d="M4 0l4 7H0z" fill="currentColor" /></svg
								>
							{/if}
							{change.text}
						</span>
					{/if}
					{#if coverage}<a
							href="#analytics-networks"
							class="inline-flex items-center hover:text-foreground hover:underline">{coverage}</a
						>{/if}
				{/if}
			</p>
		</div>
		{#if days.length > 1}
			<AnalyticsChartShare
				{days}
				title={current.label}
				color={measureColor[measure]}
				value={current.value === null ? '-' : formatValue(current.value)}
				{range}
				{filename}
				{formatValue}
			/>
		{/if}
	</div>

	<!-- The chart inside is the focusable control. This wrapper only keeps the day it chose. -->
	<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
	<div
		class="mt-4 min-w-0"
		data-testid="analytics-performance-chart"
		bind:clientWidth={width}
		onpointerdowncapture={(event) => (touching = event.pointerType !== 'mouse')}
		onclick={pin}
		{onkeydown}
	>
		{#if days.length > 1}
			<AnalyticsPerformanceChart
				{days}
				label={current.label}
				color={measureColor[measure]}
				{formatValue}
				height={width < 640 ? 210 : 300}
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
				{#if day}
					{m.analytics_behind_day({ date: axisDate.format(at(day.date)) })}
				{:else if explained}
					{m.analytics_behind_best_day({ date: axisDate.format(at(explained)) })}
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
	.measure {
		display: flex;
		min-height: 2.75rem;
		flex-shrink: 0;
		flex-direction: column;
		padding-block: 0.5rem;
		border-block-end: 2px solid transparent;
		color: var(--muted-foreground);
		font-size: 0.875rem;
		line-height: 1.25rem;
		text-align: start;
		white-space: nowrap;
	}
	.measure .value {
		font-variant-numeric: tabular-nums;
	}
	.measure[aria-pressed='true'] {
		border-color: var(--measure);
		color: var(--foreground);
		font-weight: 500;
	}
	.measure:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	@media (hover: hover) {
		.measure:enabled:hover {
			color: var(--foreground);
		}
	}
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
		.measure {
			flex-direction: row;
			gap: 0.5rem;
			padding-block: 0.75rem;
		}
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
