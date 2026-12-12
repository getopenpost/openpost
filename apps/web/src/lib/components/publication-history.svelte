<script lang="ts">
	import type { components } from '#lib/api/types.js';
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { publicationEventsInfiniteQueryOptions } from '@openpost/query-catalog';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { Button } from '@openpost/ui/components/button';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import PublicationDeliveryCard from '#lib/components/publication-delivery-card.svelte';
	import { mediaFailureDetails } from '#lib/delivery-report.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import { SvelteSet } from 'svelte/reactivity';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';

	type PublicationHistoryEvent = components['schemas']['PublicationLifecycleEventResponse'];
	type HistoryActor = components['schemas']['PublicationLifecycleActor'];
	type TimelineItem =
		| { kind: 'event'; id: string; occurredAt: string; event: PublicationHistoryEvent }
		| { kind: 'delivery'; id: string; occurredAt: string; event: PublicationHistoryEvent };

	let {
		publicationId,
		workspaceId,
		headingLevel = 2,
		showHeading = true,
		onManualResolution
	}: {
		publicationId: string;
		workspaceId: string;
		headingLevel?: 2 | 3;
		showHeading?: boolean;
		onManualResolution?: (renditionID: string) => void | Promise<void>;
	} = $props();
	let error = $state('');
	const historyInfinite = createInfiniteQuery(() =>
		publicationEventsInfiniteQueryOptions(schedulingQueryAPI, workspaceId, publicationId, {
			limit: 30
		})
	);
	const loading = $derived(historyInfinite.isPending);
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
			return left.kind === 'delivery' ? -1 : 1;
		});
	});

	$effect(() => {
		if (!historyInfinite.isError) {
			error = '';
			return;
		}
		if (historyInfinite.data) return;
		error = toUserMessage(historyInfinite.error, m.publication_history_load_failed());
	});

	async function refreshHistory() {
		error = '';
		try {
			await historyInfinite.refetch();
		} catch (cause) {
			error = toUserMessage(cause, m.publication_history_load_failed());
		}
	}

	async function loadMoreHistory() {
		if (!historyInfinite.hasNextPage || historyInfinite.isFetchingNextPage) return;
		error = '';
		try {
			await historyInfinite.fetchNextPage();
		} catch (cause) {
			error = toUserMessage(cause, m.publication_history_load_failed());
		}
	}

	function actorLabel(actor: HistoryActor) {
		if (actor.name) return actor.name;
		if (actor.kind === 'system') return m.sidebar_appearance_system();
		return actor.origin?.toUpperCase() || m.sidebar_appearance_system();
	}

	function exactDateTime(value: string) {
		return new Intl.DateTimeFormat(getLocaleTag(), {
			dateStyle: 'full',
			timeStyle: 'long',
			timeZone: workspaceCtx.settings.timezone || 'UTC'
		}).format(new Date(value));
	}

	function statusTone(status: string) {
		if (status === 'failed') return 'text-destructive bg-destructive/10';
		if (status === 'succeeded') return 'text-emerald-700 bg-emerald-500/10 dark:text-emerald-300';
		return 'text-muted-foreground bg-muted';
	}

	function eventDetails(event: PublicationHistoryEvent) {
		const details: string[] = [];
		if (event.changed_domains?.length) {
			details.push(m.draft_conflict_changed({ domains: event.changed_domains.join(', ') }));
		}
		if (event.revision) details.push(m.common_revision({ revision: event.revision }));
		if (event.destination_count) {
			details.push(m.day_posts_destination_count({ count: event.destination_count }));
		}
		return details;
	}

	function errorActionLabel(action?: string) {
		switch (action) {
			case 'retry':
				return m.activity_retry_destination();
			case 'reconnect':
				return m.common_reconnect_account();
			case 'billing':
				return m.common_open_billing();
			case 'open_provider':
				return m.activity_review_account();
			default:
				return '';
		}
	}
</script>

<section
	aria-labelledby={showHeading ? `publication-history-${publicationId}` : undefined}
	aria-label={!showHeading ? m.common_version_history() : undefined}
>
	{#if showHeading}
		<div class="mb-3 flex items-center gap-2">
			<ThemeIcon role="history" class="size-4 text-muted-foreground" />
			{#if headingLevel === 3}
				<h3 id={`publication-history-${publicationId}`} class="text-base font-semibold">
					{m.common_version_history()}
				</h3>
			{:else}
				<h2 id={`publication-history-${publicationId}`} class="text-base font-semibold">
					{m.common_version_history()}
				</h2>
			{/if}
		</div>
	{/if}

	{#if loading}
		<PageLoading layout="list" label={m.common_loading()} items={3} />
	{:else if error && events.length === 0}
		<InlineNotice tone="error" message={error}>
			{#snippet actions()}
				<Button size="sm" variant="outline" onclick={() => refreshHistory()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else}
		{#if error}
			<InlineNotice tone="error" message={error} class="mb-3" />
		{/if}
		<ol class="relative space-y-0 border-s border-border ps-5">
			{#each timelineItems as item (item.id)}
				{@const event = item.event}
				{#if item.kind === 'delivery' && event.destination && event.delivery}
					<li class="relative pb-5 last:pb-0">
						<span
							class="absolute -start-[1.7rem] top-0.5 flex size-5 items-center justify-center rounded-full bg-muted text-muted-foreground ring-4 ring-background"
							aria-hidden="true"
						>
							<ThemeIcon role="time" class="size-3" />
						</span>
						<p class="text-xs font-medium text-muted-foreground">
							{m.publication_history_effective_outcome()}
						</p>
						<time class="mt-1 block text-xs text-muted-foreground" datetime={item.occurredAt}>
							{exactDateTime(item.occurredAt)}
						</time>
						<PublicationDeliveryCard
							errorMessage={event.error?.message}
							rendition={{
								id: event.destination.rendition_id,
								platform: event.destination.platform,
								target_key: event.destination.target_key,
								status: event.destination.status,
								delivery: event.delivery
							}}
							destinationLabel={event.destination.label}
							accountAvatarUrl={event.destination.avatar_url ?? ''}
							variant="compact"
							{onManualResolution}
						/>
					</li>
				{:else}
					<li class="relative pb-5 last:pb-0">
						<span
							class={[
								'absolute -start-[1.7rem] top-0.5 flex size-5 items-center justify-center rounded-full ring-4 ring-background',
								statusTone(event.status)
							]}
							aria-hidden="true"
						>
							{#if event.status === 'failed'}
								<ProtectedIcon icon="error" class="size-3" />
							{:else if event.status === 'succeeded'}
								<ProtectedIcon icon="success" class="size-3" />
							{:else}
								<ThemeIcon role="time" class="size-3" />
							{/if}
						</span>
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
							<p class="text-sm font-medium">{event.summary}</p>
							{#if event.destination}
								<span class="inline-flex items-center gap-1 text-xs text-muted-foreground">
									<SocialAccountAvatar
										name={event.destination.label}
										platform={event.destination.platform}
										avatarUrl={event.destination.avatar_url ?? ''}
										size="sm"
									/>
									{event.destination.label} · {getPlatformName(event.destination.platform)}
								</span>
							{:else if event.platform}
								<span class="inline-flex items-center gap-1 text-xs text-muted-foreground">
									<PlatformIcon platform={event.platform} class="size-3.5" />
									{getPlatformName(event.platform)}
								</span>
							{/if}
						</div>
						{#if event.destination?.target_key}
							<p class="mt-1 font-mono text-xs break-all text-muted-foreground">
								{m.publication_delivery_target({ target: event.destination.target_key })}
							</p>
						{/if}
						<p class="mt-1 text-xs text-muted-foreground">
							<span>{actorLabel(event.actor)}</span>
							<span aria-hidden="true"> · </span>
							<time datetime={event.created_at}>
								{exactDateTime(event.created_at)}
							</time>
						</p>
						{#if eventDetails(event).length > 0}
							<p class="mt-1 text-xs text-muted-foreground">{eventDetails(event).join(' · ')}</p>
						{/if}
						{#if event.scheduled_at}
							<p class="mt-1 text-xs text-muted-foreground">
								{m.activity_report_scheduled()}:
								<time datetime={event.scheduled_at}>
									{exactDateTime(event.scheduled_at)}
								</time>
							</p>
						{/if}
						{#if event.error}
							<p class="mt-2 text-sm text-destructive">
								{event.error.message ||
									event.error.code ||
									event.error.kind ||
									m.activity_unknown_failure()}
							</p>
							{#if event.error.media_failure}
								<details class="mt-1 text-xs text-muted-foreground">
									<summary class="w-fit cursor-pointer font-medium"
										>{m.activity_delivery_details()}</summary
									>
									<p class="mt-1 font-mono wrap-anywhere">
										{#if event.error.message && event.error.code}{event.error.code}{/if}
										{mediaFailureDetails(event.error.media_failure)}
									</p>
								</details>
							{/if}
							{#if errorActionLabel(event.error.action)}
								<p class="mt-1 text-xs font-medium text-destructive">
									{errorActionLabel(event.error.action)}
								</p>
							{/if}
						{/if}
						{#if event.superseded}
							<p class="mt-2 text-xs font-medium text-muted-foreground">
								{m.publication_history_superseded()}
							</p>
						{/if}
					</li>
				{/if}
			{/each}
		</ol>
		{#if historyInfinite.hasNextPage}
			<div class="mt-4 flex justify-center">
				<Button
					variant="outline"
					size="sm"
					disabled={historyInfinite.isFetchingNextPage}
					onclick={() => loadMoreHistory()}
				>
					{historyInfinite.isFetchingNextPage
						? m.notifications_loading_more()
						: m.common_load_more()}
				</Button>
			</div>
		{/if}
	{/if}
</section>
