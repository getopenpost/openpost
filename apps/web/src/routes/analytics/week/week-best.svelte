<!-- The post that gained most in the week, as its network showed it. -->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import {
		publicationDetailQueryOptions,
		workspaceAccountsQueryOptions,
		type Week
	} from '@openpost/query-catalog';
	import { Skeleton } from '@openpost/ui/components/skeleton';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { resolveAppPath } from '#lib/app-path.ts';
	import PublicationReviewPreview from '#lib/components/publication-review-preview.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { queryAPI } from '#lib/query/api.ts';
	import { formatShare } from './week-story.ts';
	import { formatCount } from '#lib/format-number.ts';

	let {
		best,
		workspaceId,
		timeZone
	}: { best: NonNullable<Week['best']>; workspaceId: string; timeZone: string } = $props();

	const post = createQuery(() =>
		publicationDetailQueryOptions(queryAPI, workspaceId, best.publication_id)
	);
	const accounts = createQuery(() => workspaceAccountsQueryOptions(queryAPI, workspaceId));
	// Read together: a query only reports changes to what was read before they arrived.
	const shown = $derived({ publication: post.data, accounts: accounts.data });
	const published = $derived(
		new Date(best.published_at).toLocaleString(getLocaleTag(), {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
			timeZone
		})
	);
	const result = $derived({
		count: formatCount(best.gained),
		percent: formatShare(best.gained, best.total)
	});
</script>

<div class="best">
	<div class="min-w-0">
		<h2 class="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
			{m.today_best_post()}
		</h2>
		<p class="mt-3 text-lg text-pretty tabular-nums">
			{best.kind === 'views' ? m.week_best_views(result) : m.week_best_engagements(result)}
		</p>
		<a
			href={resolveAppPath(`/publications/${encodeURIComponent(best.publication_id)}`)}
			class="mt-2 inline-flex min-h-9 items-center gap-1 rounded-md text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11"
			>{published}<ThemeIcon role="chevron-right" class="size-4" /></a
		>
	</div>
	<div class="post">
		{#if shown.publication && shown.accounts}
			<PublicationReviewPreview
				publication={shown.publication}
				accounts={shown.accounts}
				only={best.rendition_id}
				time={published}
			/>
		{:else if post.isError || accounts.isError}
			<p class="text-lg [overflow-wrap:anywhere]" dir="auto">
				{best.title || m.common_untitled_post()}
			</p>
		{:else}
			<Skeleton class="aspect-square w-full" />
		{/if}
	</div>
</div>

<style>
	.best {
		display: grid;
		gap: 1.5rem;
		align-items: center;
	}
	.post {
		width: 100%;
		min-width: 0;
		max-width: 26rem;
	}
	@container (min-width: 44rem) {
		.best {
			grid-template-columns: minmax(0, 1fr) minmax(0, 26rem);
			gap: 3rem;
		}
	}
</style>
