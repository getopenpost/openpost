<!-- Which posts made outside OpenPost count in Analytics, one account at a time. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import * as Panel from '@openpost/ui/components/panel';
	import { resolveAppPath } from '#lib/app-path.ts';
	import AppSelect from '#lib/components/app-select.svelte';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import FormField from '#lib/components/form-field.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ProgressMeter from '#lib/components/progress-meter.svelte';
	import SectionLoading from '#lib/components/section-loading.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { formatCount } from '#lib/format-number.ts';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		changeExternalAnalytics,
		externalAnalyticsAPI,
		externalAnalyticsQueryOptions,
		refreshExternalResults,
		type ExternalAnalyticsChange,
		type ExternalAnalyticsState
	} from '#lib/query/external-analytics.ts';
	import { runScopedMutation } from '#lib/query/run-mutation.ts';
	import { formatDateTime } from '#lib/relative-time.ts';

	let {
		open = $bindable(false),
		workspaceId,
		accounts,
		initialAccountId = '',
		canEdit,
		timezone
	}: {
		open?: boolean;
		workspaceId: string;
		accounts: { id: string; label: string }[];
		/** The account Analytics is showing, when it is one. */
		initialAccountId?: string;
		canEdit: boolean;
		timezone: string;
	} = $props();

	let accountId = $state('');
	let url = $state('');
	let submitted = $state(false);
	/** The choice being saved, shown until the server answers. */
	let choosing = $state('');
	let pendingPaidMode = $state('');
	let saving = $state(false);
	let adding = $state(false);
	let saveError = $state('');
	let addError = $state('');

	function choose(id: string) {
		accountId = id;
		pendingPaidMode = '';
		url = '';
		submitted = false;
		choosing = '';
		saving = adding = false;
		saveError = addError = '';
	}
	$effect(() => {
		if (!open) return;
		untrack(() =>
			choose(
				(
					accounts.find(({ id }) => id === initialAccountId) ??
					accounts.find(({ id }) => id === accountId) ??
					accounts[0]
				)?.id ?? ''
			)
		);
	});

	const query = createQuery(() => {
		const options = externalAnalyticsQueryOptions(workspaceId, accountId);
		return { ...options, enabled: open && options.enabled };
	});
	const tracking = $derived(query.data);

	// The panel sits over Analytics, so what a check brings appears behind it.
	let seen: { accountId: string; result: string } | undefined;
	$effect(() => {
		if (!tracking) return;
		const next = {
			accountId: tracking.account_id,
			result: `${tracking.tracked}:${tracking.measured}`
		};
		if (seen?.accountId === next.accountId && seen.result !== next.result)
			void refreshExternalResults(workspaceId);
		seen = next;
	});

	const modeOf = (state: ExternalAnalyticsState) =>
		!state.enabled ? 'off' : state.automatic ? String(state.history_days) : 'links';
	const histories = [0, 30, 90, 365, -1] as const;
	/** Without a history the account follows only the links someone adds. */
	const changeOf = (mode: string): ExternalAnalyticsChange => {
		const history = histories.find((days) => String(days) === mode);
		return {
			enabled: mode !== 'off',
			automatic: history !== undefined,
			history_days: history ?? 0
		};
	};
	const modes = $derived(
		[
			{ value: 'off', label: m.settings_configuration_disabled() },
			{ value: 'links', label: m.external_posts_mode_links() },
			{ value: '0', label: m.external_posts_mode_now() },
			...[30, 90, 365].map((days) => ({
				value: String(days),
				label: m.external_posts_mode_days({ days })
			})),
			{ value: '-1', label: m.external_posts_mode_all() }
		]
			.filter(({ value }) => !tracking?.metered || value !== 'links')
			.filter(({ value }) => !tracking?.updates_only || value === 'off' || value === '0')
			.map((option) => ({
				...option,
				// An account that can no longer be read can still be turned off.
				disabled: tracking?.supported === false && option.value !== 'off'
			}))
	);

	const urlError = $derived.by(() => {
		try {
			const link = new URL(url.trim());
			return link.protocol === 'https:' && link.pathname !== '/'
				? ''
				: m.external_posts_link_invalid();
		} catch {
			return m.external_posts_link_invalid();
		}
	});

	const accountsLink = { label: m.common_manage_accounts(), href: '/settings?tab=accounts' };
	/** Why this account cannot be tracked, and where to fix it when that is possible. */
	const blocked = $derived.by(() => {
		if (!tracking || (tracking.supported && tracking.status !== 'permission_required')) return null;
		if (tracking.supported || tracking.reason === 'reconnect')
			return { text: m.external_posts_reconnect(), fix: accountsLink };
		if (tracking.reason === 'linkedin_member_access')
			return { text: m.external_posts_linkedin_access(), fix: null };
		if (tracking.reason === 'x_read_cost') return { text: m.external_posts_x_cost(), fix: null };
		if (tracking.reason === 'analytics_disabled')
			return { text: m.external_posts_analytics_off(), fix: accountsLink };
		if (tracking.reason === 'provider_unavailable')
			return { text: m.external_posts_unavailable(), fix: null };
		return { text: m.external_posts_unsupported(), fix: null };
	});
	const progress = $derived.by(() => {
		switch (tracking?.status) {
			case 'pending':
				return m.external_posts_pending();
			case 'partial':
				return m.external_posts_partial();
			case 'complete':
				return m.external_posts_complete();
			case 'rate_limited':
				return m.analytics_rate_limited();
			case 'cost_limited':
				return m.external_posts_cost_limited();
			case 'failed':
				return m.analytics_collection_failed();
			case 'unsupported':
				return m.external_posts_unsupported();
			default:
				return '';
		}
	});
	function linkStatus(status: string) {
		switch (status) {
			case 'tracked':
				return m.compose_links_tracked_heading();
			case 'already_tracked':
				return m.external_posts_link_known();
			case 'not_found':
				return m.external_posts_link_missing();
			default:
				return m.common_pending();
		}
	}

	async function setMode(mode: string, approve = false) {
		pendingPaidMode = '';
		if (!tracking || saving || !canEdit || mode === modeOf(tracking)) return;
		const change = changeOf(mode);
		if (tracking.metered && change.enabled) {
			if (!approve) {
				pendingPaidMode = mode;
				return;
			}
			change.allow_paid_reads = true;
		}
		const [workspace, account] = [workspaceId, accountId];
		choosing = mode;
		await runScopedMutation({
			context: m.external_posts_save_failed(),
			isCurrent: () => workspaceId === workspace && accountId === account,
			setBusy: (busy) => (saving = busy),
			setError: (message) => (saveError = message),
			run: () =>
				changeExternalAnalytics(workspace, account, () =>
					externalAnalyticsAPI.configure(workspace, account, change)
				)
		});
		if (accountId === account) choosing = '';
	}

	async function addLink() {
		submitted = true;
		if (adding || !canEdit || urlError) return;
		const [workspace, account, link] = [workspaceId, accountId, url.trim()];
		await runScopedMutation({
			context: m.external_posts_track_failed(),
			isCurrent: () => workspaceId === workspace && accountId === account,
			setBusy: (busy) => (adding = busy),
			setError: (message) => (addError = message),
			run: () =>
				changeExternalAnalytics(workspace, account, () =>
					externalAnalyticsAPI.track(workspace, account, link)
				),
			onSuccess: () => {
				url = '';
				submitted = false;
			}
		});
	}
</script>

<Panel.Root bind:open>
	<Panel.Content>
		<Panel.Header title={m.external_posts_title()} description={m.external_posts_description()} />
		<Panel.Body>
			<div class="grid min-w-0 gap-6">
				{#if accounts.length > 1}
					<FormField id="external-posts-account" label={m.common_account()}>
						{#snippet children({ id })}
							<AppSelect
								{id}
								value={accountId}
								searchable={accounts.length > 8}
								options={accounts.map(({ id: value, label }) => ({ value, label }))}
								onValueChange={choose}
							/>
						{/snippet}
					</FormField>
				{:else if accounts[0]}
					<p class="text-sm font-medium wrap-anywhere" dir="auto">{accounts[0].label}</p>
				{/if}

				{#if query.isError && !tracking}
					<InlineNotice
						tone="error"
						message={toUserMessage(query.error, m.external_posts_load_failed())}
					>
						{#snippet actions()}
							<Button variant="outline" size="sm" onclick={() => void query.refetch()}>
								{m.common_retry()}
							</Button>
						{/snippet}
					</InlineNotice>
				{:else if !tracking}
					<SectionLoading rows={2} height="h-16" />
				{:else}
					{#if blocked}
						<InlineNotice tone={blocked.fix ? 'warning' : 'info'} message={blocked.text}>
							{#snippet actions()}
								{#if blocked.fix}
									<Button variant="outline" size="sm" href={resolveAppPath(blocked.fix.href)}>
										{blocked.fix.label}
									</Button>
								{/if}
							{/snippet}
						</InlineNotice>
					{/if}

					{#if tracking.updates_only && !blocked}
						<p class="text-sm text-muted-foreground">{m.external_posts_telegram()}</p>
					{/if}
					{#if tracking.supported || tracking.enabled}
						<div class="grid gap-3">
							<FormField
								id="external-posts-mode"
								label={m.external_posts_mode()}
								description={canEdit
									? !tracking.enabled && tracking.tracked > 0
										? m.external_posts_kept()
										: undefined
									: m.external_posts_read_only()}
							>
								{#snippet children({ id, describedBy })}
									<AppSelect
										{id}
										ariaDescribedBy={describedBy}
										value={choosing || pendingPaidMode || modeOf(tracking)}
										options={modes}
										disabled={saving || !canEdit}
										onValueChange={(mode) => void setMode(mode)}
									/>
								{/snippet}
							</FormField>
							{#if pendingPaidMode && tracking.metered && !blocked && canEdit}
								<InlineNotice tone="warning" message={m.external_posts_x_confirm()}>
									{#snippet actions()}
										<Button variant="outline" size="sm" onclick={() => (pendingPaidMode = '')}>
											{m.common_cancel()}
										</Button>
										<Button size="sm" onclick={() => void setMode(pendingPaidMode, true)}>
											{m.external_posts_x_approve()}
										</Button>
									{/snippet}
								</InlineNotice>
							{:else if !tracking.enabled && !tracking.updates_only && !tracking.metered && !blocked && !tracking.tracked && canEdit}
								<p class="text-xs text-muted-foreground">{m.external_posts_new_accounts()}</p>
							{/if}
							{#if saveError}<InlineNotice tone="error" message={saveError} />{/if}
						</div>
					{/if}

					{#if tracking.enabled}
						<section class="grid gap-3" aria-label={m.common_status()}>
							{#if progress && !blocked}
								<p class="text-sm" role="status">{progress}</p>
								{#if tracking.status === 'pending' || tracking.measured < tracking.tracked}
									<ProgressMeter
										fraction={tracking.tracked ? tracking.measured / tracking.tracked : null}
										label={m.external_posts_measured()}
									/>
								{/if}
							{/if}
							<dl class="facts text-sm">
								<dt>{m.compose_links_tracked_heading()}</dt>
								<dd>{formatCount(tracking.tracked)}</dd>
								<dt>{m.external_posts_measured()}</dt>
								<dd>{formatCount(tracking.measured)}</dd>
								{#if tracking.measured < tracking.tracked}
									<dt>{m.external_posts_remaining()}</dt>
									<dd>{formatCount(tracking.tracked - tracking.measured)}</dd>
								{/if}
								{#if tracking.last_scan_at}
									<dt>{m.settings_instance_last_checked()}</dt>
									<dd>{formatDateTime(tracking.last_scan_at, timezone)}</dd>
								{/if}
								{#if tracking.next_scan_at && tracking.status !== 'pending' && !blocked}
									<dt>{m.external_posts_next_check()}</dt>
									<dd>{formatDateTime(tracking.next_scan_at, timezone)}</dd>
								{/if}
							</dl>
						</section>
					{/if}

					{#if tracking.supported && !tracking.updates_only && !tracking.metered && canEdit}
						<form
							class="grid gap-3"
							novalidate
							onsubmit={(event) => {
								event.preventDefault();
								void addLink();
							}}
						>
							<FormField
								id="external-posts-link"
								label={m.external_posts_link()}
								description={m.external_posts_link_help()}
								error={urlError}
								touched={submitted}
							>
								{#snippet children({ id, describedBy, invalid })}
									<div class="flex min-w-0 gap-2">
										<Input
											{id}
											type="url"
											inputmode="url"
											dir="ltr"
											autocomplete="off"
											placeholder="https://"
											class="min-w-0 flex-1"
											readonly={adding}
											bind:value={url}
											oninput={() => (submitted = false)}
											aria-describedby={describedBy}
											aria-invalid={invalid}
										/>
										<AsyncActionButton
											type="submit"
											variant="outline"
											state={adding ? 'pending' : 'idle'}
											label={m.common_add()}
											class="shrink-0"
										/>
									</div>
								{/snippet}
							</FormField>
							{#if addError}<InlineNotice tone="error" message={addError} />{/if}
						</form>
					{/if}

					{#if tracking.links.length > 0}
						<ul
							class="divide-y divide-border"
							aria-label={m.external_posts_links()}
							data-testid="external-post-links"
						>
							{#each tracking.links as link, index (link.url || index)}
								{@const href = externalHref(link.url)}
								<li class="grid gap-0.5 py-2.5 text-sm">
									{#if href}
										<a
											{href}
											target="_blank"
											rel="noopener noreferrer"
											dir="ltr"
											class="min-w-0 truncate rounded-sm text-ui-start hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
										>
											{link.url.replace(/^https:\/\/(www\.)?/, '')}
										</a>
									{:else if link.url}
										<span dir="ltr" class="min-w-0 truncate text-ui-start">{link.url}</span>
									{/if}
									<span class="text-xs text-muted-foreground">{linkStatus(link.status)}</span>
								</li>
							{/each}
						</ul>
					{/if}
				{/if}
			</div>
		</Panel.Body>
	</Panel.Content>
</Panel.Root>

<style>
	.facts {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: 0.375rem 1rem;
	}
	.facts dt {
		color: var(--muted-foreground);
	}
	.facts dd {
		text-align: end;
		font-variant-numeric: tabular-nums;
	}
</style>
