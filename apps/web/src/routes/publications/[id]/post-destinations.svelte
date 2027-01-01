<!-- Where one post went: each account with its live link and numbers, or its problem and fix. -->
<script lang="ts">
	import type { AnalyticsPostResult, TrackedLinkNetworkResult } from '@openpost/query-catalog';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { comparedWithUsual } from '#lib/analytics-comparison.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import OpenNetworkButton from '#lib/components/open-network-button.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { deliveryRecoveryAction, deliveryStateLabel } from '#lib/delivery-presentation.ts';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatClicks } from '#lib/tracked-links/format.ts';
	import { firstCommentProblem } from '#lib/publications/destination-state.ts';
	import { awaitsConfirmation, opensNetwork } from '#lib/publications/failure-fix.ts';
	import { refusedPartMessages } from '#lib/publications/refused-parts.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import {
		destinationState,
		destinationUrl,
		failureFix,
		failureRetryAt,
		type Destination
	} from '../post-item.ts';
	import { momentLabel, timeUntil } from '../post-time.ts';

	interface Props {
		destinations: readonly Destination[];
		/** Analytics' own result for each output, with what the account usually gets. */
		measured: readonly AnalyticsPostResult[];
		/** The networks' figures from the link report, for posts Analytics does not cover. */
		reported: readonly TrackedLinkNetworkResult[];
		label: (destination: Destination) => string | undefined;
		avatarUrl: (destination: Destination) => string | undefined;
		canEdit: boolean;
		timeZone: string;
		now: number;
		/** A retry or an edited copy is on its way. */
		busy: boolean;
		onretry: (destination: Destination) => void;
		onedit: () => void;
	}

	let {
		destinations,
		measured,
		reported,
		label,
		avatarUrl,
		canEdit,
		timeZone,
		now,
		busy,
		onretry,
		onedit
	}: Props = $props();

	const measurements = $derived(new Map(measured.map((item) => [item.rendition_id, item])));
	const networks = $derived(new Map(reported.map((item) => [item.account_id, item])));
	function numbersFor(destination: Destination) {
		const own = measurements.get(destination.id);
		const network = networks.get(destination.social_account_id);
		return {
			views: own?.visibility?.value ?? network?.impressions,
			likes: own?.metrics.likes ?? network?.likes,
			clicks: network?.clicks
		};
	}
	const numbers = $derived(new Map(destinations.map((item) => [item.id, numbersFor(item)])));
	/** Columns some network reported, so the same number lines up from row to row. */
	const columns = $derived(
		(
			[
				{ key: 'views', label: m.analytics_views() },
				{ key: 'likes', label: m.analytics_likes() },
				{ key: 'clicks', label: m.common_clicks() }
			] as const
		).filter(({ key }) => [...numbers.values()].some((item) => item[key] !== undefined))
	);
	/** The same comparison Analytics shows: views, or engagement where no views are reported. */
	function comparison(destination: Destination) {
		const own = measurements.get(destination.id);
		const label = own && comparedWithUsual(own.visibility?.value ?? own.engagement, own.usual);
		return label && own.usual ? { label, posts: own.usual.posts } : undefined;
	}
	const accounts = $derived(Map.groupBy(destinations, (item) => item.social_account_id));
	// One press is enough to lead with; the rest of the failures stay quiet.
	const leading = $derived(
		destinations.find(
			(item) =>
				destinationState(item) === 'failed' && !['wait', 'review'].includes(failureFix(item, now))
		)?.id
	);
</script>

{#snippet fixButton(destination: Destination, name: string)}
	{@const fix = failureFix(destination, now)}
	{@const variant = destination.id === leading ? 'default' : 'outline'}
	{#if fix === 'reconnect'}
		<Button
			{variant}
			size="sm"
			href={resolveAppPath(
				`/settings?tab=accounts&account_id=${encodeURIComponent(destination.social_account_id)}`
			)}
			aria-label={`${m.common_reconnect_account()}: ${name}`}
		>
			{m.common_reconnect_account()}
		</Button>
	{:else if fix === 'edit'}
		<Button
			{variant}
			size="sm"
			disabled={busy}
			aria-label={`${m.publication_delivery_edit_retry()}: ${name}`}
			onclick={onedit}
		>
			{m.publication_delivery_edit_retry()}
		</Button>
	{:else if fix === 'retry'}
		<Button
			{variant}
			size="sm"
			disabled={busy}
			aria-label={`${m.publication_delivery_retry()}: ${name}`}
			onclick={() => onretry(destination)}
		>
			{m.publication_delivery_retry()}
		</Button>
	{/if}
{/snippet}

<ul class="divide-y border-y" data-testid="post-destinations">
	{#each destinations as destination (destination.id)}
		{@const platform = getPlatformName(destination.account?.platform || destination.platform)}
		{@const name = label(destination) || destination.account?.display_name || platform}
		{@const state = destinationState(destination)}
		{@const url = externalHref(destinationUrl(destination))}
		{@const compared = state === 'live' ? comparison(destination) : undefined}
		{@const retryAt = failureRetryAt(destination, now)}
		{@const recovery = deliveryRecoveryAction(destination.delivery, destination.status)}
		<li class="flex min-w-0 items-start gap-3 py-3.5">
			<SocialAccountAvatar
				{name}
				platform={destination.platform}
				avatarUrl={destination.account?.avatar_url || avatarUrl(destination) || ''}
				class="shrink-0"
			/>
			<div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-6 gap-y-2">
				<div class="min-w-0 flex-1 basis-40">
					<p class="truncate text-sm font-medium"><bdi>{name}</bdi></p>
					<p class="flex flex-wrap items-center gap-x-1.5 text-sm text-muted-foreground">
						{platform}
						{#if destination.remote_unavailable_at}
							<Badge tone="neutral">{m.analytics_evidence_unavailable()}</Badge>
						{:else}
							<span aria-hidden="true">·</span>
							{#if retryAt}
								<span class="flex items-center gap-1 text-warning-foreground">
									<ThemeIcon role="time" class="size-3.5" />{m.posts_will_retry()}
								</span>
							{:else}
								<span class={state === 'failed' ? 'text-destructive' : undefined}>
									{deliveryStateLabel(destination.delivery?.state || destination.status)}
								</span>
							{/if}
						{/if}
						{#if compared}
							<span aria-hidden="true">·</span>
							<Tip label={m.analytics_usual_basis({ count: compared.posts })}>
								{#snippet trigger(props)}
									<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
									<span {...props} tabindex="0" class="text-foreground">{compared.label}</span>
								{/snippet}
							</Tip>
						{/if}
					</p>
					{#if destination.target_key && (accounts.get(destination.social_account_id)?.length ?? 0) > 1}
						<p class="font-mono text-xs break-all text-muted-foreground">
							{destination.target_key}
						</p>
					{/if}
				</div>
				{#if state === 'live'}
					{@const result = numbers.get(destination.id)}
					{#if result && columns.some(({ key }) => result[key] !== undefined)}
						<dl class="flex min-w-0 flex-wrap gap-3 max-sm:basis-full">
							{#each columns as { key, label: heading } (key)}
								{@const value = result[key]}
								<!-- A number the network never gave leaves a gap. It is not a zero. -->
								{#if value === undefined}
									<div class="hidden w-14 sm:block"></div>
								{:else}
									<div class="flex min-w-14 flex-col-reverse sm:text-end">
										<dt class="text-xs text-muted-foreground">{heading}</dt>
										<dd class="text-base leading-6 font-semibold tabular-nums">
											{formatClicks(value)}
										</dd>
									</div>
								{/if}
							{/each}
						</dl>
					{/if}
					{@const commentProblem = firstCommentProblem(destination)}
					{#if commentProblem}
						<p class="basis-full text-sm [overflow-wrap:anywhere]">
							{m.publishing_setting_first_comment()}: {commentProblem}
						</p>
					{/if}
					{#each refusedPartMessages(destination) as message (message)}
						<p class="basis-full text-sm [overflow-wrap:anywhere]">{message}</p>
					{/each}
				{:else if state === 'failed'}
					<div class="min-w-0 basis-full space-y-3">
						<p class="text-sm [overflow-wrap:anywhere]">
							{destination.error_message ||
								destination.delivery?.terminal_reason ||
								m.activity_unknown_failure()}
							{#if retryAt}
								<span class="text-muted-foreground">
									{m.posts_next_try({
										time: momentLabel(retryAt, timeZone, now),
										when: timeUntil(retryAt, now)
									})}
								</span>
							{:else if recovery === 'manual_resolution' && !destination.error_message}
								<span class="text-muted-foreground">
									{m.publication_delivery_manual_resolution_help()}
								</span>
							{:else if recovery === 'reconcile'}
								<span class="text-muted-foreground">{m.publication_delivery_reconcile()}</span>
							{/if}
						</p>
						<div class="flex flex-wrap gap-2 empty:hidden">
							{#if canEdit && !retryAt}{@render fixButton(destination, name)}{/if}
							{#if opensNetwork(destination, now)}<OpenNetworkButton {destination} {name} />{/if}
						</div>
					</div>
				{:else if awaitsConfirmation(destination)}
					<div class="min-w-0 basis-full space-y-3">
						{#if destination.error_message}
							<p class="text-sm [overflow-wrap:anywhere]">{destination.error_message}</p>
						{/if}
						<OpenNetworkButton {destination} {name} />
					</div>
				{/if}
			</div>
			{#if url}
				<Button
					href={url}
					target="_blank"
					rel="noreferrer"
					variant="ghost"
					size="icon-sm"
					class="shrink-0 text-muted-foreground"
					aria-label={`${m.publication_view_on_platform({ platform })}: ${name}`}
				>
					<ThemeIcon role="external-link" class="size-4" />
				</Button>
			{/if}
		</li>
	{/each}
</ul>
