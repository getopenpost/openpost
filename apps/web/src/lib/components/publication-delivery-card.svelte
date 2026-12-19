<script lang="ts">
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import type { components } from '#lib/api/types.js';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getPlatformName } from '#lib/utils.ts';
	import { deliveryRecoveryAction, deliveryStateLabel } from '#lib/delivery-presentation.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	type ApiRendition = components['schemas']['RenditionResponse'];
	type Rendition = Pick<
		ApiRendition,
		'id' | 'platform' | 'target_key' | 'status' | 'external_url' | 'delivery' | 'account'
	> &
		Partial<Pick<ApiRendition, 'error_message' | 'error_action' | 'remote_unavailable_at'>>;

	let {
		rendition,
		destinationLabel,
		accountAvatarUrl = '',
		variant = 'card',
		retrying = false,
		errorMessage = '',
		onRetry,
		onEdit,
		onManualResolution
	}: {
		rendition: Rendition;
		destinationLabel?: string;
		accountAvatarUrl?: string | null;
		variant?: 'card' | 'compact';
		retrying?: boolean;
		/** Overrides the human failure reason when the caller has a better one. */
		errorMessage?: string;
		onRetry?: (renditionID: string) => void | Promise<void>;
		/** Opens the post for editing. Offered instead of Retry when retrying cannot succeed. */
		onEdit?: (renditionID: string) => void | Promise<void>;
		onManualResolution?: (renditionID: string) => void | Promise<void>;
	} = $props();

	const delivery = $derived(rendition.delivery);
	const unavailable = $derived(Boolean(rendition.remote_unavailable_at));
	const externalURL = $derived(delivery?.external_url || rendition.external_url);
	const presentedState = $derived(delivery?.state || rendition.status);
	const recoveryAction = $derived(deliveryRecoveryAction(delivery, rendition.status));
	// Validation-style failures cannot succeed on retry; the post needs an edit first.
	const needsEdit = $derived(
		rendition.error_action === 'edit' || delivery?.error_kind === 'validation'
	);
	// Prefer the canonical server-projected destination identity; the explicit
	// avatar prop remains only as a fallback for callers whose rendition type
	// carries no projection (action outcomes) or cached pages read before it.
	const projectedPlatform = $derived(rendition.account?.platform || rendition.platform);
	const platformName = $derived(getPlatformName(projectedPlatform));
	const projectedName = $derived(
		destinationLabel || rendition.account?.display_name || platformName
	);
	const projectedAvatarUrl = $derived(rendition.account?.avatar_url || accountAvatarUrl || '');
	const failed = $derived(['failed', 'rejected', 'manual_resolution'].includes(presentedState));
	// The human reason leads; engine codes stay in the diagnostic report.
	const reason = $derived(
		failed
			? errorMessage ||
					rendition.error_message ||
					delivery?.terminal_reason ||
					m.activity_unknown_failure()
			: ''
	);
	const tone = $derived.by(() => {
		if (['live', 'published', 'success'].includes(presentedState)) return 'success' as const;
		if (failed) return 'destructive' as const;
		if (['queued', 'submitted', 'processing', 'awaiting_user'].includes(presentedState)) {
			return 'info' as const;
		}
		return 'neutral' as const;
	});

	function formatAttempt(value: string) {
		return new Intl.DateTimeFormat(getLocaleTag(), {
			dateStyle: 'medium',
			timeStyle: 'short'
		}).format(new Date(value));
	}
</script>

<article
	class={[
		'flex min-w-0 items-start gap-3',
		variant === 'card' ? 'rounded-xl border bg-card p-4' : 'py-3'
	]}
>
	<SocialAccountAvatar
		name={projectedName}
		platform={projectedPlatform}
		avatarUrl={projectedAvatarUrl}
		size="sm"
		class="mt-0.5 shrink-0"
	/>
	<div class="min-w-0 flex-1">
		<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
			<p class="min-w-0 truncate font-medium">{projectedName}</p>
			<span class="text-xs text-muted-foreground">{platformName}</span>
			{#if unavailable}
				<Badge tone="neutral">{m.analytics_evidence_unavailable()}</Badge>
			{:else}
				<Badge {tone} class="shrink-0">{deliveryStateLabel(presentedState)}</Badge>
			{/if}
		</div>
		{#if reason}
			<p class="mt-1.5 text-sm text-destructive">{reason}</p>
		{/if}
		{#if rendition.target_key}
			<p class="mt-1 font-mono text-xs break-all text-muted-foreground">
				{m.publication_delivery_target({ target: rendition.target_key })}
			</p>
		{/if}
		{#if delivery?.last_reconciled_at}
			<p class="mt-1 text-xs text-muted-foreground">
				{m.publication_delivery_reconciled({ date: formatAttempt(delivery.last_reconciled_at) })}
			</p>
		{:else if delivery?.next_reconciliation_at}
			<p class="mt-1 text-xs text-muted-foreground">
				{m.publication_delivery_reconciliation_due({
					date: formatAttempt(delivery.next_reconciliation_at)
				})}
			</p>
		{/if}
		{#if recoveryAction === 'retry' && needsEdit && onEdit}
			<Button class="mt-3" size="sm" onclick={() => onEdit?.(rendition.id)}>
				{m.publication_delivery_edit_retry()}
			</Button>
		{:else if recoveryAction === 'retry' && onRetry}
			<Button class="mt-3" size="sm" disabled={retrying} onclick={() => onRetry?.(rendition.id)}>
				{retrying ? m.common_loading() : m.publication_delivery_retry()}
			</Button>
		{:else if recoveryAction === 'reconcile'}
			<p class="mt-2 text-sm text-muted-foreground">{m.publication_delivery_reconcile()}</p>
		{:else if recoveryAction === 'manual_resolution'}
			<p class="mt-2 text-sm text-muted-foreground">
				{m.publication_delivery_manual_resolution_help()}
			</p>
			{#if onManualResolution}
				<Button
					class="mt-3"
					variant="outline"
					size="sm"
					onclick={() => onManualResolution(rendition.id)}
				>
					{m.publication_delivery_review_destination()}
				</Button>
			{/if}
		{/if}
	</div>
	{#if !unavailable && externalURL}
		<Button
			href={externalURL}
			target="_blank"
			rel="noreferrer"
			variant="ghost"
			size="sm"
			class="shrink-0 text-muted-foreground"
		>
			{m.publication_view_on_platform({ platform: platformName })}
			<ThemeIcon role="external-link" class="ms-1.5 size-3.5" />
		</Button>
	{/if}
</article>
