<!-- Network activity and tracked clicks for one published post. -->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import ClickReport from './click-report.svelte';
	import { linkReportQuery, type TrackedLinkPlacement } from '#lib/query/tracked-links.ts';
	import { formatClicks, shortLabel } from './format.ts';

	interface Props {
		workspaceId: string;
		publicationId: string;
		/** Whether the published text carried a web address, tracked or not. */
		hasLinks: boolean;
		accountLabel: (accountId: string) => string | undefined;
		/** Starts a new post from this one. Omitted for people who cannot edit. */
		onreuse?: () => void;
		reusing?: boolean;
	}

	let {
		workspaceId,
		publicationId,
		hasLinks,
		accountLabel,
		onreuse,
		reusing = false
	}: Props = $props();

	const uid = $props.id();
	let days = $state(30);
	const query = createQuery(() => ({
		...linkReportQuery(workspaceId, { publication_id: publicationId, days }),
		placeholderData: (previous) => previous
	}));
	const report = $derived(query.data);
	const placements = $derived(report?.placements ?? []);
	// A link shared only across this post's accounts still counts toward its total.
	// Servers without has_attributable_links fall back to exclusive placements.
	const attributable = $derived(
		Boolean(report?.has_attributable_links) || placements.some((placement) => !placement.shared)
	);
	const network = $derived(report?.network ?? []);
	const hasNetworkMetrics = $derived(
		network.some(
			(item) =>
				item.impressions !== undefined || item.likes !== undefined || item.clicks !== undefined
		)
	);
	const metric = (value: number | undefined) => (value === undefined ? '-' : formatClicks(value));

	function destination(placement: { account_id: string; platform: string }) {
		return accountLabel(placement.account_id) || getPlatformName(placement.platform);
	}
	function placementURL(placement: TrackedLinkPlacement) {
		const link = report?.links.find((item) => item.id === placement.link_id);
		return link ? shortLabel(link) : '';
	}
</script>

{#if network.length && hasNetworkMetrics}
	<section aria-labelledby={`${uid}-network`}>
		<SectionHeading id={`${uid}-network`} class="mb-2">{m.links_network_stats()}</SectionHeading>
		<table class="w-full text-sm">
			<thead class="text-muted-foreground">
				<tr class="border-b">
					<th scope="col" class="py-2 text-start font-normal">{m.common_account()}</th>
					<th scope="col" class="py-2 ps-2 text-end font-normal">{m.analytics_impressions()}</th>
					<th scope="col" class="py-2 ps-2 text-end font-normal">{m.analytics_likes()}</th>
					<th scope="col" class="py-2 ps-2 text-end font-normal">{m.common_clicks()}</th>
				</tr>
			</thead>
			<tbody class="divide-y">
				{#each network as item, index (`${item.account_id}:${index}`)}
					<tr>
						<th scope="row" class="max-w-0 py-2.5 text-start font-normal">
							<span class="flex min-w-0 items-center gap-2">
								<PlatformIcon platform={item.platform} class="size-4 shrink-0" />
								<span class="truncate">{destination(item)}</span>
							</span>
						</th>
						<td class="w-24 py-2.5 ps-2 text-end tabular-nums">{metric(item.impressions)}</td>
						<td class="w-16 py-2.5 ps-2 text-end tabular-nums">{metric(item.likes)}</td>
						<td class="w-16 py-2.5 ps-2 text-end tabular-nums">{metric(item.clicks)}</td>
					</tr>
				{/each}
			</tbody>
		</table>
		{#if attributable && network.some((item) => item.clicks !== undefined)}
			<p class="mt-2 text-sm text-muted-foreground">{m.links_click_counts()}</p>
		{/if}
	</section>
{/if}

{#if placements.length || (hasLinks && !report && (query.isPending || query.isError))}
	<ClickReport
		{report}
		{days}
		ondays={(value) => (days = value)}
		error={query.isError ? query.error : undefined}
		onretry={() => void query.refetch()}
		filename={`post-${publicationId}`}
		attributable={attributable || !report}
	/>
	{#if placements.length}
		<section aria-labelledby={`${uid}-placements`}>
			<SectionHeading id={`${uid}-placements`} class="mb-2"
				>{m.compose_ai_context_links()}</SectionHeading
			>
			<ul class="divide-y border-y">
				{#each placements as placement, index (`${placement.link_id}:${placement.account_id}:${index}`)}
					<li>
						<a
							class="flex min-h-14 items-center gap-3 py-2 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring"
							href={resolveAppPath(
								`/analytics/links/${placement.link_id}?post=${encodeURIComponent(publicationId)}`
							)}
						>
							<PlatformIcon platform={placement.platform} class="size-5 shrink-0" />
							<span class="min-w-0 flex-1">
								<span class="block truncate text-sm font-medium">{destination(placement)}</span>
								<span class="block truncate text-xs text-muted-foreground"
									><bdi>{placementURL(placement)}</bdi></span
								>
							</span>
							{#if placement.shared}
								<Badge>{m.links_shared()}</Badge>
							{:else}
								<span class="text-sm font-medium tabular-nums"
									>{report?.partial && placement.clicks === 0
										? '-'
										: formatClicks(placement.clicks)}</span
								>
							{/if}
							<ThemeIcon role="chevron-right" class="size-4 shrink-0 text-muted-foreground" />
						</a>
					</li>
				{/each}
			</ul>
			{#if placements.some((placement) => placement.shared)}
				<p class="mt-2 text-xs text-muted-foreground">{m.links_shared_reason()}</p>
			{/if}
		</section>
	{/if}
{:else if report && hasLinks}
	<section class="flex flex-wrap items-center justify-between gap-3 border-y py-4">
		<p class="text-sm">{m.links_untracked()}</p>
		{#if onreuse}
			<Button variant="outline" size="sm" disabled={reusing} onclick={onreuse}
				>{m.links_use_in_new_post()}</Button
			>
		{/if}
	</section>
{/if}
