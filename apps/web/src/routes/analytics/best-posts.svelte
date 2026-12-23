<script lang="ts">
	import { resolve } from '$app/paths';
	import { hasEngagementMeasurement } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import type { AnalyticsMeasure, TimelinePost } from '#lib/analytics-chart.ts';
	import { analyticsMetricLabel } from '#lib/analytics-metric-label.ts';
	import type { components } from '#lib/api/types.js';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import PostPicture from './post-picture.svelte';

	type Content = components['schemas']['ContentOverview'];

	let {
		highlights,
		content,
		total,
		posts,
		measure,
		suggested,
		timezone,
		canEdit,
		busy,
		loading,
		entries,
		hasMore,
		loadingMore,
		onmore,
		onrepurpose,
		formatValue
	}: {
		/** The best posts of the whole range, ranked by the server. */
		highlights: Content[];
		/** Every result, in the same order, a page at a time. */
		content: Content[];
		total: number;
		posts: TimelinePost[];
		measure: AnalyticsMeasure;
		/** Variants the server found well above their account's usual engagement. */
		suggested: string[];
		timezone: string;
		canEdit: boolean;
		/** The variant being prepared for repurposing. */
		busy: string;
		loading: boolean;
		entries: (item: Content) => ObjectMenuEntry[];
		hasMore: boolean;
		loadingMore: boolean;
		onmore: () => void;
		onrepurpose: (item: Content) => void;
		formatValue: (value: number) => string;
	} = $props();

	let showAll = $state(false);
	let openId = $state('');
	const locale = getLocaleTag();
	const date = $derived(
		new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: timezone })
	);
	const times = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
	const wholeTimes = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
	const postById = $derived(new Map(posts.map((post) => [post.publication_id, post])));
	const usualById = $derived(new Map(highlights.map((item) => [item.rendition_id, item.usual])));
	const rows = $derived(showAll || highlights.length === 0 ? content : highlights);
	const tooFew = $derived(
		!showAll && highlights.length > 0 && highlights.every((item) => !item.usual)
	);
	const byEngagement = $derived(measure === 'engagement');

	function result(item: Content) {
		if (byEngagement) return hasEngagementMeasurement(item) ? formatValue(item.engagement) : '-';
		return item.visibility ? formatValue(item.visibility.value) : '-';
	}
	function comparison(item: Content) {
		const usual = usualById.get(item.rendition_id);
		if (!usual || usual.value <= 0) return '';
		const value = byEngagement ? item.engagement : (item.visibility?.value ?? 0);
		const ratio = value / usual.value;
		if (ratio >= 1.25)
			return m.analytics_times_usual({ times: (ratio >= 10 ? wholeTimes : times).format(ratio) });
		return ratio >= 0.8 ? m.analytics_near_usual() : m.analytics_below_usual();
	}
	function freshness(item: Content) {
		switch (item.freshness?.freshness) {
			case 'time_sensitive':
				return `${m.freshness_time_sensitive()}. ${m.freshness_review()}`;
			case 'evergreen':
				return m.freshness_evergreen();
			case 'historical':
				return m.freshness_historical();
			case 'uncertain':
				return `${m.freshness_uncertain()}. ${m.freshness_review()}`;
			default:
				return '';
		}
	}
	function metricValue(item: Content, key: string, value: number) {
		const unit = item.metric_metadata?.[key]?.unit;
		if (unit === 'basis_points')
			return new Intl.NumberFormat(locale, {
				style: 'percent',
				maximumFractionDigits: 2
			}).format(value / 10_000);
		if (unit === 'milliseconds')
			return value < 60_000
				? `${formatValue(value / 1000)}s`
				: `${formatValue(value / 60_000)} min`;
		return formatValue(value);
	}
	/** A title cut from the post's own words reads better as the words. */
	function title(item: Content) {
		const words = item.excerpt.startsWith(item.title) ? item.excerpt : item.title;
		return words || m.common_untitled_post();
	}
	const rowMenu = (item: Content): ObjectMenuEntry[] => [
		{
			kind: 'item',
			id: 'details',
			label: openId === item.rendition_id ? m.analytics_hide_details() : m.analytics_show_details(),
			icon: 'analytics',
			run: () => (openId = openId === item.rendition_id ? '' : (item.rendition_id ?? ''))
		},
		...entries(item)
	];
</script>

<section aria-labelledby="analytics-posts-heading">
	<div class="flex items-baseline justify-between gap-3">
		<SectionHeading id="analytics-posts-heading">{m.analytics_what_worked()}</SectionHeading>
		<span class="text-xs text-muted-foreground"
			>{m.analytics_since_published({
				measure: byEngagement ? m.analytics_summary_engagement() : m.analytics_visibility()
			})}</span
		>
	</div>
	{#if rows.length === 0}
		<p class="py-8 text-sm text-muted-foreground">{m.analytics_content_empty()}</p>
	{:else}
		<ol
			class={['mt-2 divide-y divide-border transition-opacity', loading && 'opacity-60']}
			aria-busy={loading}
		>
			{#each rows as item (item.rendition_id)}
				{@const compared = comparison(item)}
				{@const usual = usualById.get(item.rendition_id)}
				{@const note = freshness(item)}
				<li class="py-3" data-testid={showAll ? 'analytics-content-row' : 'analytics-highlight'}>
					<div class="flex min-w-0 items-center gap-3 sm:gap-4">
						<PostPicture
							post={postById.get(item.publication_id ?? '')}
							class="size-12 sm:size-14"
						/>
						<div class="min-w-0 flex-1">
							<a
								href={resolve('/publications/[id]', { id: item.publication_id ?? '' })}
								class="line-clamp-2 rounded-sm text-sm leading-5 font-medium wrap-anywhere hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
								dir="auto">{title(item)}</a
							>
							<p
								class="mt-1 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground sm:flex-nowrap"
							>
								{#if item.platform !== 'youtube'}
									<PlatformIcon platform={item.platform} class="size-3.5 shrink-0" />
									<span class="sr-only sm:hidden">{getPlatformName(item.platform)}</span>
								{/if}
								<span class="hidden truncate sm:inline"
									>{formatSocialAccountName(item.username, item.platform) ||
										getPlatformName(item.platform)}</span
								>
								<span class="shrink-0"
									><span class="hidden sm:inline">·&nbsp;</span>{date.format(
										new Date(item.published_at)
									)}</span
								>
								{#if compared && usual}
									<span class="whitespace-nowrap sm:hidden">{compared}</span>
								{/if}
							</p>
							{#if note}<p class="mt-1 text-xs text-muted-foreground" role="status">{note}</p>{/if}
						</div>
						{#if canEdit && suggested.includes(item.rendition_id ?? '')}
							<Button
								variant="outline"
								size="sm"
								class="hidden sm:inline-flex"
								disabled={Boolean(busy)}
								onclick={() => onrepurpose(item)}
							>
								{busy === item.rendition_id ? m.analytics_repurposing() : m.analytics_repurpose()}
							</Button>
						{/if}
						<div class="shrink-0 text-end sm:min-w-20">
							<p class="text-base font-semibold tabular-nums sm:text-lg">{result(item)}</p>
							{#if compared && usual}
								<Tip label={m.analytics_usual_basis({ count: usual.posts })}>
									{#snippet trigger(props)}
										<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
										<span
											{...props}
											tabindex="0"
											class="hidden text-xs text-muted-foreground sm:inline">{compared}</span
										>
									{/snippet}
								</Tip>
							{/if}
						</div>
						<ObjectActionsMenu
							label={m.common_actions_for({ name: title(item) })}
							entries={rowMenu(item)}
							class="-me-2 shrink-0"
						/>
					</div>
					{#if openId === item.rendition_id}
						<dl class="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-sm">
							{#each Object.entries(item.metrics) as [key, value] (key)}
								<div>
									<dt class="text-xs text-muted-foreground">{analyticsMetricLabel(key)}</dt>
									<dd class="font-medium tabular-nums">{metricValue(item, key, value)}</dd>
								</div>
							{:else}
								<p class="text-muted-foreground">{m.analytics_no_measurement()}</p>
							{/each}
						</dl>
					{/if}
				</li>
			{/each}
		</ol>
		{#if tooFew}
			<p class="mt-2 text-xs text-muted-foreground">{m.analytics_usual_too_few()}</p>
		{/if}
		<div class="mt-2 flex flex-wrap gap-2">
			{#if showAll && hasMore}
				<Button variant="outline" size="sm" onclick={onmore} disabled={loadingMore}>
					{loadingMore ? m.analytics_loading_more() : m.analytics_load_more()}
				</Button>
			{/if}
			{#if highlights.length > 0 && total > highlights.length}
				<Button
					variant="ghost"
					size="sm"
					class="-ms-2.5"
					aria-expanded={showAll}
					onclick={() => (showAll = !showAll)}
				>
					{showAll ? m.analytics_show_top_posts() : m.analytics_show_all_posts({ count: total })}
				</Button>
			{/if}
		</div>
	{/if}
</section>
