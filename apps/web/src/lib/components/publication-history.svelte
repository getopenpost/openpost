<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { publicationEventsInfiniteQueryOptions } from '@openpost/query-catalog';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { Button } from '@openpost/ui/components/button';
	import Disclosure from '#lib/components/disclosure.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import PublicationDeliveryCard from '#lib/components/publication-delivery-card.svelte';
	import { mediaFailureDetails, pastFailureMessage } from '#lib/delivery-report.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { changedParts } from '#lib/changed-parts.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import { SvelteSet } from 'svelte/reactivity';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';

	type PublicationHistoryEvent = components['schemas']['PublicationLifecycleEventResponse'];
	type HistoryActor = components['schemas']['PublicationLifecycleActor'];
	type TimelineItem = {
		kind: 'event' | 'delivery';
		id: string;
		occurredAt: string;
		event: PublicationHistoryEvent;
	};

	let {
		publicationId,
		workspaceId,
		headingLevel = 2,
		showHeading = true
	}: {
		publicationId: string;
		workspaceId: string;
		headingLevel?: 2 | 3;
		showHeading?: boolean;
	} = $props();

	const historyInfinite = createInfiniteQuery(() =>
		publicationEventsInfiniteQueryOptions(schedulingQueryAPI, workspaceId, publicationId, {
			limit: 30
		})
	);
	const error = $derived(
		historyInfinite.isError && !historyInfinite.isFetching
			? toUserMessage(historyInfinite.error, m.publication_history_load_failed())
			: ''
	);
	// Pages stay in the Query cache under the workspace+publication key.
	const events = $derived.by(() => {
		const seen = new Set<string>();
		const items: PublicationHistoryEvent[] = [];
		for (const page of historyInfinite.data?.pages ?? []) {
			for (const event of page.items) {
				if (seen.has(event.id)) continue;
				seen.add(event.id);
				items.push(event);
			}
		}
		return items;
	});
	const timelineItems = $derived.by(() => {
		const renditionIDs = new SvelteSet<string>();
		const items: TimelineItem[] = events.map((event) => ({
			kind: 'event',
			id: `event:${event.id}`,
			occurredAt: event.created_at,
			event
		}));
		for (const event of events) {
			const renditionID = event.destination?.rendition_id;
			if (!renditionID || !event.delivery || renditionIDs.has(renditionID)) continue;
			renditionIDs.add(renditionID);
			items.push({
				kind: 'delivery',
				id: `delivery:${renditionID}`,
				occurredAt: event.delivery.last_reconciled_at || event.delivery.current_attempt_created_at,
				event
			});
		}
		return items.toSorted((left, right) => {
			const chronological = Date.parse(right.occurredAt) - Date.parse(left.occurredAt);
			if (chronological !== 0) return chronological;
			return left.kind === right.kind ? 0 : left.kind === 'delivery' ? -1 : 1;
		});
	});

	const timeZone = $derived(workspaceCtx.settings.timezone || 'UTC');
	const date = $derived(new Intl.DateTimeFormat(getLocaleTag(), { dateStyle: 'medium', timeZone }));
	const time = $derived(new Intl.DateTimeFormat(getLocaleTag(), { timeStyle: 'long', timeZone }));
	const days = $derived(
		Map.groupBy(timelineItems, (item) => date.format(new Date(item.occurredAt)))
	);

	function actorLabel(actor: HistoryActor) {
		if (actor.name) return actor.name;
		if (actor.kind === 'system') return m.sidebar_appearance_system();
		return actor.origin?.toUpperCase() || m.links_unknown();
	}

	function isDraftSave(event: PublicationHistoryEvent) {
		return (
			event.status === 'succeeded' &&
			(event.type === 'draft_created' || event.type === 'draft_updated')
		);
	}

	function authoredRevision(event: PublicationHistoryEvent) {
		if (event.status !== 'succeeded' || event.actor.kind !== 'user') return;
		if (event.type === 'created' || event.type === 'edited' || event.type === 'schedule_changed') {
			return event.revision;
		}
	}

	function eventSummary(event: PublicationHistoryEvent) {
		if (event.type === 'created') return m.workflows_post_created();
		if (
			(event.type === 'edited' || event.type === 'schedule_changed') &&
			event.changed_domains?.length
		) {
			return m.publication_history_changed({ domains: changedParts(event.changed_domains) });
		}
		if (isDraftSave(event)) return m.common_draft_saved();
		return event.summary;
	}

	function errorActionLabel(action: string | undefined, platform: string) {
		switch (action) {
			case 'retry':
				return m.activity_retry_destination();
			case 'reconnect':
				return m.common_reconnect_account();
			case 'billing':
				return m.common_open_billing();
			case 'open_provider':
				return platform ? m.publication_delivery_open_network({ platform }) : '';
			default:
				return '';
		}
	}
</script>

{#snippet failure()}
	<InlineNotice tone="error" message={error}>
		{#snippet actions()}
			<Button
				size="sm"
				variant="outline"
				onclick={() =>
					historyInfinite.isFetchNextPageError
						? historyInfinite.fetchNextPage()
						: historyInfinite.refetch()}
			>
				{m.common_retry()}
			</Button>
		{/snippet}
	</InlineNotice>
{/snippet}

{#snippet attribution(event: PublicationHistoryEvent, revisionHeading = false)}
	{#if revisionHeading}
		<span class="text-foreground">{eventSummary(event)}</span>
		<span aria-hidden="true"> · </span>
	{:else if event.revision}
		<span class="font-medium text-foreground"
			>{m.common_revision({ revision: event.revision })}</span
		>
		<span aria-hidden="true"> · </span>
	{/if}
	<bdi>{actorLabel(event.actor)}</bdi>
	{#if event.destination_count}
		<span aria-hidden="true"> · </span>
		{m.day_posts_destination_count({ count: event.destination_count })}
	{/if}
{/snippet}

{#snippet eventDetails(event: PublicationHistoryEvent)}
	{#if event.changed_domains?.length && event.type !== 'edited' && event.type !== 'schedule_changed'}
		<p class="mt-1">
			{m.publication_history_changed({ domains: changedParts(event.changed_domains) })}
		</p>
	{/if}
	{#if event.destination}
		<div class="mt-1 flex items-center gap-1.5">
			<SocialAccountAvatar
				name={event.destination.label}
				platform={event.destination.platform}
				avatarUrl={event.destination.avatar_url ?? ''}
				size="sm"
			/>
			<span
				><bdi>{event.destination.label}</bdi> · {getPlatformName(event.destination.platform)}</span
			>
		</div>
	{:else if event.platform}
		<div class="mt-1 flex items-center gap-1.5">
			<PlatformIcon platform={event.platform} class="size-3.5" />
			{getPlatformName(event.platform)}
		</div>
	{/if}
	{#if event.scheduled_at}
		{@const scheduled = new Date(event.scheduled_at)}
		<p class="mt-1">
			{m.activity_report_scheduled()}:
			<time datetime={event.scheduled_at}>{date.format(scheduled)} {time.format(scheduled)}</time>
		</p>
	{/if}
	{#if event.error}
		<p class="mt-2 text-sm text-destructive">
			{event.error.message ||
				pastFailureMessage(
					event.error.kind,
					getPlatformName(event.destination?.platform || event.platform || '')
				)}
		</p>
		{#if event.error.code || event.error.media_failure}
			<Disclosure
				summary={m.activity_delivery_details()}
				summaryClass="min-h-8 py-1 text-xs pointer-coarse:min-h-11"
			>
				<p class="font-mono">
					{event.error.code}
					{#if event.error.media_failure}{mediaFailureDetails(event.error.media_failure)}{/if}
				</p>
			</Disclosure>
		{/if}
		{@const action = errorActionLabel(
			event.error.action,
			getPlatformName(event.destination?.platform || event.platform || '')
		)}
		{#if action}
			<p class="mt-1 font-medium text-destructive">
				{action}
			</p>
		{/if}
	{/if}
	{#if event.superseded}
		<p class="mt-2 font-medium">
			{m.publication_history_superseded()}
		</p>
	{/if}
{/snippet}

<section
	class="min-w-0 space-y-4 wrap-anywhere"
	aria-labelledby={showHeading ? `publication-history-${publicationId}` : undefined}
	aria-label={!showHeading ? m.common_version_history() : undefined}
>
	{#if showHeading}
		<svelte:element
			this={headingLevel === 3 ? 'h3' : 'h2'}
			id={`publication-history-${publicationId}`}
			class="flex items-center gap-2 text-base font-semibold"
		>
			<ThemeIcon role="history" class="size-4 text-muted-foreground" />
			{m.common_version_history()}
		</svelte:element>
	{/if}

	{#if historyInfinite.isPending}
		<PageLoading layout="list" label={m.common_loading()} items={3} />
	{:else if error && !historyInfinite.isFetchNextPageError}
		{@render failure()}
	{:else if !timelineItems.length && !historyInfinite.hasNextPage}
		<EmptyState
			size="sm"
			themeIconRole="history"
			title={m.publication_history_empty()}
			{headingLevel}
		/>
	{/if}

	{#each days as [day, items] (day)}
		<div>
			<svelte:element
				this={headingLevel === 3 ? 'h4' : 'h3'}
				class="mb-3 text-xs font-medium text-muted-foreground">{day}</svelte:element
			>
			<ol>
				{#each items as item (item.id)}
					{@const event = item.event}
					{@const delivery = item.kind === 'delivery'}
					{@const status = delivery ? '' : event.status}
					{@const revision = delivery ? undefined : authoredRevision(event)}
					{@const compact =
						!delivery &&
						isDraftSave(event) &&
						event.actor.kind === 'system' &&
						!event.error &&
						!event.superseded}
					<li
						class="relative flex min-w-0 gap-2 pb-3 before:absolute before:start-2.5 before:top-2.5 before:-bottom-2.5 before:border-s before:border-border last:pb-0 last:before:hidden"
					>
						{#if compact}
							<span class="relative grid size-5 shrink-0 place-items-center" aria-hidden="true">
								<span class="size-1.5 rounded-full bg-muted-foreground ring-2 ring-background"
								></span>
							</span>
						{:else}
							<span
								class={[
									'relative flex size-5 shrink-0 items-center justify-center rounded-full ring-4 ring-background',
									status === 'failed'
										? 'bg-action-destructive text-action-destructive-foreground'
										: status === 'succeeded'
											? 'bg-success text-success-foreground'
											: 'bg-muted text-muted-foreground'
								]}
								aria-hidden="true"
							>
								{#if status === 'failed'}
									<ProtectedIcon icon="error" class="size-3" />
								{:else if status === 'succeeded'}
									<ProtectedIcon icon="success" class="size-3" />
								{:else}
									<ThemeIcon role="time" class="size-3" />
								{/if}
							</span>
						{/if}
						<div class="min-w-0 flex-1 text-xs text-muted-foreground">
							{#if status === 'failed'}
								<span class="sr-only">{m.activity_status_failed()}</span>
							{:else if status === 'succeeded'}
								<span class="sr-only">{m.settings_audit_result_succeeded()}</span>
							{/if}
							<div class="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
								{#if revision}
									<svelte:element
										this={headingLevel === 3 ? 'h5' : 'h4'}
										class="text-sm font-semibold text-foreground tabular-nums"
										>{m.common_revision({ revision })}</svelte:element
									>
								{:else if compact}
									<p class="leading-5">
										{eventSummary(event)}
										<span aria-hidden="true"> · </span>
										{@render attribution(event)}
									</p>
								{:else}
									<p class="text-sm font-medium text-foreground">
										{delivery ? m.publication_history_effective_outcome() : eventSummary(event)}
									</p>
								{/if}
								<time class="tabular-nums" datetime={item.occurredAt}
									>{time.format(new Date(item.occurredAt))}</time
								>
							</div>
							{#if delivery && event.destination && event.delivery}
								<div class="text-sm text-foreground">
									<PublicationDeliveryCard
										errorMessage={event.error?.message}
										rendition={{
											id: event.destination.rendition_id,
											platform: event.destination.platform,
											target_key: event.destination.target_key,
											status: event.destination.status,
											delivery: event.delivery,
											error_action: event.error?.action
										}}
										destinationLabel={event.destination.label}
										accountAvatarUrl={event.destination.avatar_url ?? ''}
										variant="compact"
									/>
								</div>
							{:else}
								{#if !compact}
									<p class="mt-0.5">{@render attribution(event, !!revision)}</p>
								{/if}
								{@render eventDetails(event)}
							{/if}
						</div>
					</li>
				{/each}
			</ol>
		</div>
	{/each}
	{#if error && historyInfinite.isFetchNextPageError}
		{@render failure()}
	{:else if historyInfinite.hasNextPage}
		<div class="flex justify-center">
			<Button
				variant="outline"
				size="sm"
				disabled={historyInfinite.isFetching}
				aria-busy={historyInfinite.isFetchingNextPage}
				onclick={() => historyInfinite.fetchNextPage()}
			>
				{historyInfinite.isFetchingNextPage ? m.notifications_loading_more() : m.common_load_more()}
			</Button>
		</div>
	{/if}
</section>
