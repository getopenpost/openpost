<script lang="ts">
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { createQuery } from '@tanstack/svelte-query';
	import { upcomingPublicationsQueryOptions } from '@openpost/query-catalog';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { publicationInvalidationForWorkspace } from '#lib/publication-invalidation.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { formatClockTime } from '#lib/relative-time.ts';

	let {
		onNavigate,
		compact = false
	}: {
		onNavigate: (href: string) => void;
		/** Drafts share the sidebar, so short windows show fewer posts rather than half of one. */
		compact?: boolean;
	} = $props();

	const visibleCount = 3;
	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const options = $derived(
		upcomingPublicationsQueryOptions(schedulingQueryAPI, workspaceId, visibleCount)
	);
	const scheduledQuery = createQuery(() => options);
	const scheduled = $derived(scheduledQuery.data?.items ?? []);
	const count = $derived(scheduledQuery.data?.total || scheduled.length);

	let handledInvalidationRevision = 0;
	$effect(() => {
		const batch = ui.publicationInvalidations;
		if (batch.revision === 0 || batch.revision === handledInvalidationRevision) return;
		handledInvalidationRevision = batch.revision;
		const invalidation = publicationInvalidationForWorkspace(batch, workspaceId);
		if (!invalidation) return;
		if (!invalidation.scopes.some((scope) => scope === 'activity' || scope === 'calendar')) return;
		void queryClient.invalidateQueries({
			queryKey: options.queryKey,
			exact: true
		});
	});

	function startOfDay(value: Date) {
		return new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
	}

	/** "Today 09:00", "Tomorrow 14:30", "Thu 09:00", then a short date. */
	function slotLabel(value: string) {
		const locale = getLocaleTag();
		const date = new Date(value);
		const time = formatClockTime(date);
		const days = Math.round((startOfDay(date) - startOfDay(new Date())) / 86_400_000);
		if (days === 0 || days === 1) {
			const day = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(days, 'day');
			return `${day.charAt(0).toLocaleUpperCase(locale)}${day.slice(1)} ${time}`;
		}
		if (days > 1 && days < 7) {
			return `${date.toLocaleDateString(locale, { weekday: 'short' })} ${time}`;
		}
		return `${date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })} ${time}`;
	}

	function postTitle(publication: (typeof scheduled)[number]) {
		return publication.source_text.trim() || publication.title.trim() || m.common_untitled_post();
	}
</script>

{#if scheduled.length > 0}
	<section
		class={['shrink-0', compact && '[@media(max-height:49rem)]:hidden']}
		aria-labelledby="sidebar-up-next-heading"
		data-testid="sidebar-up-next"
	>
		<div class="mb-1 flex h-7 items-center justify-between px-2">
			<span
				id="sidebar-up-next-heading"
				class="flex items-center gap-1.5 text-xs font-medium text-sidebar-foreground/70"
			>
				{m.sidebar_up_next()}
				<span class="font-normal tabular-nums" aria-label={m.sidebar_scheduled_count({ count })}
					>{count}</span
				>
			</span>
			<button
				type="button"
				class="rounded-sm px-1.5 py-1 text-xs font-medium text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none"
				onclick={() => onNavigate('/publications?tab=scheduled')}
			>
				{m.sidebar_view_all()}
			</button>
		</div>
		<ul class="space-y-0.5">
			{#each scheduled as publication, index (publication.id)}
				{@const href = `/publications/${encodeURIComponent(publication.id)}`}
				<li
					class={[
						compact && index === 2 && '[@media(max-height:55rem)]:hidden',
						compact && index === 1 && '[@media(max-height:52rem)]:hidden'
					]}
				>
					<a
						href={resolve(href as '/')}
						class={[
							'flex min-h-10 items-center gap-2.5 rounded-md px-2 py-1 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none',
							page.url.pathname === href && 'bg-sidebar-accent/60'
						]}
					>
						<span class="h-7 w-0.5 shrink-0 rounded-full bg-primary/70" aria-hidden="true"></span>
						<span class="min-w-0 flex-1">
							<TruncatedText
								text={postTitle(publication)}
								side="right"
								class="text-xs leading-5 font-medium text-sidebar-foreground/88"
							/>
							<time
								datetime={publication.scheduled_at}
								class="block text-xs leading-4 text-sidebar-foreground/70 tabular-nums"
								>{slotLabel(publication.scheduled_at!)}</time
							>
						</span>
					</a>
				</li>
			{/each}
		</ul>
	</section>
{/if}
