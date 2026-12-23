<script lang="ts">
	import {
		notificationPreferencesQueryOptions,
		notificationQueryKeys
	} from '@openpost/query-catalog';
	import { createQuery } from '@tanstack/svelte-query';
	import { onMount, untrack } from 'svelte';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { notificationQueryAPI } from '#lib/query/notifications.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import AppToast from '#lib/components/app-toast.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import * as Select from '@openpost/ui/components/select';
	import SectionHeader from '#lib/components/section-header.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getLocaleTag } from '#lib/i18n.ts';

	type NotificationMute = components['schemas']['Mute'];
	interface MuteMutationView {
		readonly session: QueryMutationSession;
		readonly workspaceID: string;
		readonly revision: number;
		readonly requestSequence: number;
	}

	let {
		workspaceID = '',
		workspaceName = '',
		notify = showToast,
		queryStatus = 'local'
	}: {
		workspaceID?: string;
		workspaceName?: string;
		notify?: typeof showToast;
		queryStatus?: 'local' | 'parent';
	} = $props();
	let mutes = $state.raw<NotificationMute[]>([]);
	let muteScope = $state<'account' | 'workspace'>('account');
	const muteDurations = [
		{ hours: 1, label: () => m.common_1_hour() },
		{ hours: 8, label: () => m.notifications_mute_for_hours({ count: 8 }) },
		{ hours: 24, label: () => m.notifications_mute_for_day() },
		{ hours: 168, label: () => m.notifications_mute_for_week() }
	] as const;
	let muteHours = $state('8');
	let createRequests = $state(0);
	let endingMuteIDs = $state.raw<Set<string>>(new Set());
	let mutationRevision = 0;
	let mutationRequestSequence = 0;
	let mutationWorkspaceID = '';
	let expiryTimer: ReturnType<typeof setTimeout> | undefined;
	const muting = $derived(createRequests > 0);
	const preferencesQuery = createQuery(
		() => ({
			...notificationPreferencesQueryOptions(notificationQueryAPI),
			enabled: queryStatus === 'local'
		}),
		() => queryClient
	);
	const loading = $derived(preferencesQuery.isPending && !preferencesQuery.data);
	const initialError = $derived(
		preferencesQuery.isError && !preferencesQuery.data
			? queryErrorMessage(preferencesQuery.error)
			: ''
	);
	const staleError = $derived(
		preferencesQuery.isError && preferencesQuery.data
			? queryErrorMessage(preferencesQuery.error)
			: ''
	);
	let appliedPreferences: components['schemas']['PreferenceSettings'] | undefined;

	onMount(() => {
		return () => clearExpiryTimer();
	});

	$effect(() => {
		const data = preferencesQuery.data;
		if (!data || data === appliedPreferences) return;
		untrack(() => {
			appliedPreferences = data;
			applyMutes(data.mutes);
		});
	});

	$effect(() => {
		const nextWorkspaceID = workspaceID;
		if (nextWorkspaceID === mutationWorkspaceID) return;
		untrack(() => {
			mutationWorkspaceID = nextWorkspaceID;
			mutationRevision += 1;
			createRequests = 0;
			endingMuteIDs = new Set();
		});
	});

	function clearExpiryTimer() {
		if (expiryTimer !== undefined) clearTimeout(expiryTimer);
		expiryTimer = undefined;
	}

	function scheduleExpiryRefresh() {
		clearExpiryTimer();
		const nextExpiry = mutes.reduce((nearest, mute) => {
			const expiry = new Date(mute.ends_at).getTime();
			return expiry > Date.now() && expiry < nearest ? expiry : nearest;
		}, Number.POSITIVE_INFINITY);
		if (!Number.isFinite(nextExpiry)) return;
		const delay = Math.min(Math.max(nextExpiry - Date.now() + 25, 0), 2_147_000_000);
		expiryTimer = setTimeout(() => {
			applyMutes(mutes);
			void preferencesQuery.refetch();
		}, delay);
	}

	function applyMutes(nextMutes: NotificationMute[] | null | undefined) {
		const now = Date.now();
		mutes = (nextMutes ?? []).filter((mute) => new Date(mute.ends_at).getTime() > now);
		scheduleExpiryRefresh();
	}

	function muteEndLabel(endsAt: string) {
		return new Intl.DateTimeFormat(getLocaleTag(), {
			year: 'numeric',
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
			timeZoneName: 'short'
		}).format(new Date(endsAt));
	}

	async function createMute() {
		const view = captureMuteMutationView();
		const end = new Date(Date.now() + Number(muteHours) * 60 * 60 * 1000);
		if (muteScope === 'workspace' && !workspaceID) {
			notify(m.notifications_mute_workspace_unavailable(), 'error');
			return;
		}
		createRequests += 1;
		const {
			data,
			error: apiError,
			response
		} = await client.POST('/notifications/mutes', {
			body: {
				scope: muteScope,
				workspace_id: muteScope === 'workspace' ? workspaceID : undefined,
				ends_at: end.toISOString()
			}
		});
		const sessionIsCurrent = settleQueryMutationSession(view.session, response);
		if (view.revision === mutationRevision) {
			createRequests = Math.max(0, createRequests - 1);
		}
		if (!sessionIsCurrent) return;
		if (apiError || !data) {
			if (muteMutationViewIsCurrent(view)) {
				notify(
					apiError?.status === 400 ? m.notifications_mute_invalid() : m.notifications_mute_failed(),
					'error'
				);
			}
			return;
		}
		const reconciled = await reconcileQueryMutation(queryClient, view.session, {
			cancel: [{ queryKey: notificationQueryKeys.preferences(), exact: true }],
			reconcile: () => {
				if (view.requestSequence !== mutationRequestSequence) return;
				queryClient.setQueryData(notificationQueryKeys.preferences(), data);
			},
			invalidate: [{ queryKey: notificationQueryKeys.preferences(), exact: true }]
		});
		if (!reconciled || !muteMutationViewIsCurrent(view)) return;
		notify(m.notifications_mute_created(), 'success');
	}

	async function endMute(id: string) {
		const view = captureMuteMutationView();
		endingMuteIDs = new Set(endingMuteIDs).add(id);
		const {
			data,
			error: apiError,
			response
		} = await client.DELETE('/notifications/mutes/{id}', {
			params: { path: { id } }
		});
		const sessionIsCurrent = settleQueryMutationSession(view.session, response);
		if (view.revision === mutationRevision) {
			const remaining = new Set(endingMuteIDs);
			remaining.delete(id);
			endingMuteIDs = remaining;
		}
		if (!sessionIsCurrent) return;
		if (apiError || !data) {
			if (muteMutationViewIsCurrent(view)) {
				notify(m.notifications_mute_end_failed(), 'error');
			}
			return;
		}
		const reconciled = await reconcileQueryMutation(queryClient, view.session, {
			cancel: [{ queryKey: notificationQueryKeys.preferences(), exact: true }],
			reconcile: () => {
				if (view.requestSequence !== mutationRequestSequence) return;
				queryClient.setQueryData(notificationQueryKeys.preferences(), data);
			},
			invalidate: [{ queryKey: notificationQueryKeys.preferences(), exact: true }]
		});
		if (!reconciled || !muteMutationViewIsCurrent(view)) return;
		notify(m.notifications_mute_ended(), 'success');
	}

	function captureMuteMutationView(): MuteMutationView {
		return {
			session: captureQueryMutationSession(),
			workspaceID,
			revision: mutationRevision,
			requestSequence: ++mutationRequestSequence
		};
	}

	function muteMutationViewIsCurrent(view: MuteMutationView) {
		return (
			view.revision === mutationRevision &&
			view.workspaceID === workspaceID &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	function queryErrorMessage(cause: unknown) {
		return toUserMessage(cause, m.notifications_preferences_load_failed());
	}
</script>

<section id="notification-mutes" class="scroll-mt-24 space-y-4 border-t pt-6">
	<SectionHeader title={m.notifications_mutes_heading()} />
	{#if queryStatus === 'local' && initialError}
		<InlineNotice tone="error" message={initialError}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => void preferencesQuery.refetch()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else}
		{#if queryStatus === 'local' && staleError}
			<AppToast
				message={staleError}
				tone="error"
				actionLabel={m.common_retry()}
				onAction={() => void preferencesQuery.refetch()}
			/>
		{/if}
		{#if mutes.length > 0}
			<ul class="divide-y" aria-label={m.notifications_active_mutes()}>
				{#each mutes as mute (mute.id)}
					<li class="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0">
						<p class="min-w-0 text-sm wrap-anywhere">
							<span class="font-medium">
								{mute.scope === 'workspace'
									? m.notifications_mute_workspace({
											workspace: mute.workspace_name || mute.workspace_id || workspaceName
										})
									: m.common_all_workspaces()}
							</span>
							<span class="block text-muted-foreground">
								{m.notifications_muted_until({ end: muteEndLabel(mute.ends_at) })}
							</span>
						</p>
						<Button
							variant="outline"
							size="sm"
							disabled={endingMuteIDs.has(mute.id)}
							onclick={() => void endMute(mute.id)}
						>
							{endingMuteIDs.has(mute.id)
								? m.notifications_mute_ending()
								: m.notifications_mute_end_now()}
						</Button>
					</li>
				{/each}
			</ul>
		{/if}
		<div
			class="grid grid-cols-2 items-end gap-3 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_auto]"
			aria-busy={loading}
		>
			<div class="col-span-2 grid min-w-0 gap-2 sm:col-span-1">
				<label class="text-sm font-medium" for="notification-mute-scope">
					{m.notifications_mute_scope()}
				</label>
				<Select.Root type="single" bind:value={muteScope}>
					<Select.Trigger id="notification-mute-scope" class="w-full min-w-0 text-start text-sm">
						<span class="truncate">
							{muteScope === 'workspace'
								? m.notifications_mute_workspace({ workspace: workspaceName })
								: m.common_all_workspaces()}
						</span>
					</Select.Trigger>
					<Select.Content>
						<Select.Item value="account">{m.common_all_workspaces()}</Select.Item>
						<Select.Item value="workspace" disabled={!workspaceID}>
							{m.notifications_mute_workspace({ workspace: workspaceName })}
						</Select.Item>
					</Select.Content>
				</Select.Root>
			</div>
			<div class="grid min-w-0 gap-2">
				<label class="text-sm font-medium" for="notification-mute-duration">
					{m.notifications_mute_duration()}
				</label>
				<Select.Root type="single" bind:value={muteHours}>
					<Select.Trigger
						id="notification-mute-duration"
						class="min-h-fit w-full min-w-0 text-start text-sm leading-5 wrap-anywhere whitespace-normal"
					>
						{muteDurations.find((duration) => String(duration.hours) === muteHours)?.label()}
					</Select.Trigger>
					<Select.Content>
						{#each muteDurations as duration (duration.hours)}
							<Select.Item value={String(duration.hours)}>{duration.label()}</Select.Item>
						{/each}
					</Select.Content>
				</Select.Root>
			</div>
			<Button
				variant="outline"
				class="min-h-fit py-1 whitespace-normal"
				disabled={loading || muting}
				onclick={() => void createMute()}
			>
				{muting ? m.notifications_mute_creating() : m.notifications_mute_create()}
			</Button>
		</div>
	{/if}
</section>
