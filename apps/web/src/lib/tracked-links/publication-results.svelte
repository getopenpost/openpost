<!-- Tracked clicks for one published post. -->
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
	import type { ReportDays } from './report-labels.ts';
	import { NO_VALUE } from '#lib/format-number.ts';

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
	let days = $state<ReportDays>(30);
	const query = createQuery(() => ({
		...linkReportQuery(workspaceId, { publication_id: publicationId, days }),
		placeholderData: (previous) => previous
	}));
	const report = $derived(query.data);
	const placements = $derived(report?.placements ?? []);
	const links = $derived(new Map(report?.links.map((link) => [link.id, shortLabel(link)])));
	// A link shared only across this post's accounts still counts toward its total.
	// Servers without has_attributable_links fall back to exclusive placements.
	const attributable = $derived(
		Boolean(report?.has_attributable_links) || placements.some((placement) => !placement.shared)
	);
	function destination(placement: { account_id: string; platform: string }) {
		return accountLabel(placement.account_id) || getPlatformName(placement.platform);
	}
	function placementURL(placement: TrackedLinkPlacement) {
		return links.get(placement.link_id) ?? '';
	}
</script>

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
	{#if attributable && report?.network.some((item) => item.clicks !== undefined)}
		<p class="text-sm text-muted-foreground">{m.links_click_counts()}</p>
	{/if}
	{#if placements.length}
		<section aria-labelledby={`${uid}-placements`}>
			<SectionHeading id={`${uid}-placements`} class="mb-2">
				{m.compose_ai_context_links()}
			</SectionHeading>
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
								<span class="block truncate text-xs text-muted-foreground">
									<bdi>{placementURL(placement)}</bdi>
								</span>
							</span>
							{#if placement.shared}
								<Badge>{m.links_shared()}</Badge>
							{:else}
								<span class="text-sm font-medium tabular-nums">
									{report?.partial && placement.clicks === 0
										? NO_VALUE
										: formatClicks(placement.clicks)}
								</span>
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
			<Button variant="outline" size="sm" disabled={reusing} onclick={onreuse}>
				{m.links_use_in_new_post()}
			</Button>
		{/if}
	</section>
{/if}
