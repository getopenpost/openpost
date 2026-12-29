<script lang="ts">
	import * as Select from '@openpost/ui/components/select';
	import {
		notificationPreferencesQueryOptions,
		notificationQueryKeys
	} from '@openpost/query-catalog';
	import { createQuery } from '@tanstack/svelte-query';
	import { onDestroy, untrack } from 'svelte';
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
	import {
		notificationTopicEmailFrequencies,
		notificationTopicGroups,
		notificationTopicLabel,
		type NotificationTopicDefinition
	} from '#lib/notification-topics.ts';
	import AppToast from '#lib/components/app-toast.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getSettingsAutosave } from '#lib/settings-autosave.svelte.ts';
	import NotificationMutes from '#lib/components/notification-mutes.svelte';
	import QueueReminderSettings from '#lib/components/queue-reminder-settings.svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Switch } from '@openpost/ui/components/switch';
	import { Input } from '@openpost/ui/components/input';
	import TimezoneSelect from '#lib/components/timezone-select.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';

	type ChannelPreference = components['schemas']['ChannelPreference'];
	type Preferences = Record<string, ChannelPreference>;
	type EmailFrequency = 'off' | 'immediate' | 'daily';

	let {
		workspaceID = '',
		workspaceName = '',
		notify = showToast
	}: {
		workspaceID?: string;
		workspaceName?: string;
		notify?: typeof showToast;
	} = $props();

	const autosave = getSettingsAutosave();
	let saving = $state(false);
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	let saveRequestSequence = 0;
	let saveViewRevision = 0;
	let mutationWorkspaceID = '';
	let preferences = $state.raw<Preferences>({});
	let topicDefinitions = $state.raw<NotificationTopicDefinition[]>([]);
	const eventGroups = $derived(notificationTopicGroups(topicDefinitions));
	let savedSnapshot = $state('');
	let emailAvailable = $state(false);
	let emailAddress = $state('');
	let digestTime = $state('09:00');
	let digestTimezone = $state('UTC');
	const dirty = $derived(currentSnapshot() !== savedSnapshot);
	const preferencesQuery = createQuery(
		() => notificationPreferencesQueryOptions(notificationQueryAPI),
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
	const reportInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.notifications
	);
	$effect(() => reportInitialLoad(loading));
	let appliedPreferences: components['schemas']['PreferenceSettings'] | undefined;

	$effect(() => {
		const nextWorkspaceID = workspaceID;
		if (nextWorkspaceID === mutationWorkspaceID) return;
		untrack(() => {
			mutationWorkspaceID = nextWorkspaceID;
			saveViewRevision += 1;
			saving = false;
		});
	});

	onDestroy(() => {
		// Leaving right after a change still saves it. While a save is in flight the timer keeps
		// waiting for it, so the newer edits go last.
		if (saveTimer === undefined || saving) return;
		clearTimeout(saveTimer);
		savePending();
	});

	function currentSnapshot() {
		return JSON.stringify({
			preferences,
			digest_time: digestTime,
			digest_timezone: digestTimezone
		});
	}

	// Compares directly instead of reading `dirty`, which stops updating once the panel is left.
	function savePending() {
		saveTimer = undefined;
		if (currentSnapshot() !== savedSnapshot && digestTime)
			void (autosave ? autosave.track(save()) : save());
	}

	// Preferences save on their own shortly after each change, so a run of
	// clicks becomes one request.
	function scheduleSave() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(() => {
			if (saving) scheduleSave();
			else savePending();
		}, 400);
	}

	$effect(() => {
		const data = preferencesQuery.data;
		if (!data || data === appliedPreferences || (savedSnapshot && dirty)) return;
		untrack(() => {
			appliedPreferences = data;
			applyPreferences(data);
		});
	});

	function applyPreferences(data: components['schemas']['PreferenceSettings']) {
		preferences = data.preferences;
		topicDefinitions = data.topic_definitions ?? [];
		digestTime = data.digest_configured ? data.digest_time : '09:00';
		digestTimezone = data.digest_configured
			? data.digest_timezone
			: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
		savedSnapshot = JSON.stringify({
			preferences: data.preferences,
			digest_time: digestTime,
			digest_timezone: digestTimezone
		});
		emailAvailable = data.email_available;
		emailAddress = data.email_address;
	}

	function preferenceFor(definition: NotificationTopicDefinition): ChannelPreference {
		return preferences[definition.id] ?? definition.default_preference;
	}

	function preferenceForID(eventType: string): ChannelPreference {
		const definition = topicDefinitions.find((candidate) => candidate.id === eventType);
		return preferences[eventType] ?? definition?.default_preference ?? fallbackPreference();
	}

	function fallbackPreference(): ChannelPreference {
		return { in_app: false, email_frequency: 'off' };
	}

	function updateInApp(eventType: string, enabled: boolean) {
		preferences = {
			...preferences,
			[eventType]: { ...preferenceForID(eventType), in_app: enabled }
		};
		scheduleSave();
	}

	function updateEmailFrequency(eventType: string, frequency: string | undefined) {
		const parsedFrequency = parseEmailFrequency(frequency);
		if (!parsedFrequency) return;
		preferences = {
			...preferences,
			[eventType]: {
				...preferenceForID(eventType),
				email_frequency: parsedFrequency
			}
		};
		scheduleSave();
	}

	function parseEmailFrequency(frequency: string | undefined): EmailFrequency | null {
		switch (frequency) {
			case 'off':
			case 'immediate':
			case 'daily':
				return frequency;
			default:
				return null;
		}
	}

	async function save() {
		const view = {
			session: captureQueryMutationSession(),
			requestSequence: ++saveRequestSequence,
			viewRevision: saveViewRevision,
			workspaceID
		} satisfies {
			session: QueryMutationSession;
			requestSequence: number;
			viewRevision: number;
			workspaceID: string;
		};
		const body = {
			preferences,
			digest_time: digestTime,
			digest_timezone: digestTimezone
		};
		saving = true;
		try {
			const {
				data,
				error: apiError,
				response
			} = await client.PUT('/notifications/preferences', { body });
			if (!settleQueryMutationSession(view.session, response)) return;
			if (apiError || !data) {
				if (saveViewIsCurrent(view)) {
					notify(
						apiError?.status === 400
							? m.notifications_preferences_invalid()
							: m.notifications_preferences_save_failed(),
						'error'
					);
				}
				return;
			}
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				cancel: [{ queryKey: notificationQueryKeys.preferences(), exact: true }],
				reconcile: () => {
					if (view.requestSequence !== saveRequestSequence) return;
					queryClient.setQueryData(notificationQueryKeys.preferences(), data);
				}
			});
			if (!reconciled || !saveViewIsCurrent(view)) return;
			// Keep edits made while this request was in flight; they save next.
			if (JSON.stringify(body) === currentSnapshot()) applyPreferences(data);
			else {
				savedSnapshot = JSON.stringify(body);
				scheduleSave();
			}
		} finally {
			if (view.requestSequence === saveRequestSequence && view.viewRevision === saveViewRevision) {
				saving = false;
			}
		}
	}

	function saveViewIsCurrent(view: {
		session: QueryMutationSession;
		requestSequence: number;
		viewRevision: number;
		workspaceID: string;
	}) {
		return (
			view.requestSequence === saveRequestSequence &&
			view.viewRevision === saveViewRevision &&
			view.workspaceID === workspaceID &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	function queryErrorMessage(cause: unknown) {
		return toUserMessage(cause, m.notifications_preferences_load_failed());
	}

	function frequencyLabel(frequency: string) {
		if (frequency === 'daily') return m.notifications_email_frequency_daily();
		if (frequency === 'immediate') return m.notifications_email_frequency_immediate();
		return m.notifications_email_frequency_off();
	}
</script>

{#snippet emailFrequencyControl(
	definition: NotificationTopicDefinition,
	preference: ChannelPreference
)}
	<Select.Root
		type="single"
		value={preference.email_frequency}
		disabled={!definition.email_mutable}
		onValueChange={(value) => updateEmailFrequency(definition.id, value)}
	>
		<Select.Trigger
			class="min-h-fit w-full gap-1 px-2 text-start text-sm leading-5 whitespace-normal sm:gap-2 sm:px-2.5"
			aria-label={`${notificationTopicLabel(definition.id)} · ${m.notifications_email_frequency()}`}
		>
			<span class="min-w-0 wrap-anywhere">{frequencyLabel(preference.email_frequency)}</span>
		</Select.Trigger>
		<Select.Content>
			{#each notificationTopicEmailFrequencies(definition) as frequency (frequency)}
				<Select.Item value={frequency}>{frequencyLabel(frequency)}</Select.Item>
			{/each}
		</Select.Content>
	</Select.Root>
{/snippet}

{#if loading}
	<PageLoading layout="list" label={m.common_loading()} items={5} />
{:else if initialError}
	<InlineNotice tone="error" message={initialError}>
		{#snippet actions()}
			<Button variant="outline" size="sm" onclick={() => void preferencesQuery.refetch()}
				>{m.common_retry()}</Button
			>
		{/snippet}
	</InlineNotice>
{:else}
	<div class="space-y-8">
		{#if staleError}
			<AppToast
				message={staleError}
				tone="error"
				actionLabel={m.common_retry()}
				onAction={() => void preferencesQuery.refetch()}
			/>
		{/if}
		<section id="notification-delivery" class="scroll-mt-24 space-y-4">
			<SectionHeader
				title={m.notifications_delivery_heading()}
				description={emailAvailable
					? m.notifications_email_recipient({ email: emailAddress })
					: m.notifications_email_unavailable()}
				class="wrap-anywhere"
			/>

			{#if topicDefinitions.some((topic) => !topic.in_app_mutable)}
				<p class="flex items-center gap-2 text-xs text-muted-foreground sm:hidden">
					<ThemeIcon role="lock" class="size-3.5 shrink-0" />
					{m.notifications_in_app()} · {m.notifications_in_app_required()}
				</p>
			{/if}
			{#each eventGroups as group, index (group.id)}
				<table
					class="w-full table-fixed text-sm wrap-anywhere hyphens-auto"
					aria-label={group.label}
				>
					<thead>
						<tr class="border-b">
							<th scope="col" class="py-2 text-start font-semibold">
								{group.label}<span class="sr-only"> · {m.notifications_event()}</span>
							</th>
							<th
								scope="col"
								class="w-14 px-1 py-2 text-center text-xs font-medium text-muted-foreground sm:w-36"
							>
								<span class={{ 'sr-only': index > 0 }}>{m.notifications_in_app()}</span>
							</th>
							{#if emailAvailable}
								<th
									scope="col"
									class="w-29 py-2 text-start text-xs font-medium text-muted-foreground sm:w-40"
								>
									<span class={{ 'sr-only': index > 0 }}>{m.common_email()}</span>
								</th>
							{/if}
						</tr>
					</thead>
					<tbody class="divide-y">
						{#each group.topics as definition (definition.id)}
							{@const eventType = definition.id}
							{@const preference = preferenceFor(definition)}
							<tr>
								<th scope="row" class="py-2.5 text-start font-normal sm:pe-2">
									{notificationTopicLabel(eventType)}
								</th>
								<td class="px-1 py-1 text-center">
									{#if definition.in_app_mutable}
										<Switch
											class="mx-auto flex"
											checked={preference.in_app}
											aria-label={`${notificationTopicLabel(eventType)} · ${m.notifications_in_app()}`}
											onCheckedChange={(checked) => updateInApp(eventType, checked)}
										/>
									{:else}
										<span
											class="flex items-center justify-center gap-1.5 text-xs leading-4 text-muted-foreground"
										>
											<ThemeIcon role="lock" class="size-3.5 shrink-0" aria-hidden="true" />
											<span class="max-sm:sr-only">{m.notifications_in_app_required()}</span>
										</span>
									{/if}
								</td>
								{#if emailAvailable}
									<td class="py-1.5 sm:py-2">
										{@render emailFrequencyControl(definition, preference)}
									</td>
								{/if}
							</tr>
						{/each}
					</tbody>
				</table>
			{/each}
		</section>

		{#if emailAvailable}
			<section
				class="grid gap-4 border-t pt-6 sm:grid-cols-[10rem_minmax(0,1fr)]"
				aria-label={m.notifications_digest_time()}
			>
				<div class="grid min-w-0 gap-2">
					<label class="text-sm font-medium" for="notification-digest-time">
						{m.notifications_digest_time()}
					</label>
					<Input
						id="notification-digest-time"
						bind:value={digestTime}
						type="time"
						onchange={scheduleSave}
					/>
				</div>
				<div class="grid min-w-0 gap-2">
					<label class="text-sm font-medium" for="notification-digest-timezone">
						{m.common_timezone()}
					</label>
					<TimezoneSelect
						id="notification-digest-timezone"
						triggerClass="min-h-fit w-full min-w-0 text-start text-sm leading-5 whitespace-normal wrap-anywhere"
						bind:value={digestTimezone}
						onchange={scheduleSave}
					/>
				</div>
			</section>
		{/if}

		<NotificationMutes {workspaceID} {workspaceName} {notify} queryStatus="parent" />
	</div>
{/if}

<!-- Queue reminders load on their own, so a preferences failure never hides them or holds the
	settings page skeleton open. -->
{#if workspaceID && workspaceCtx.currentWorkspace?.can_edit}
	<div id="notification-queue" class="mt-8 scroll-mt-24 border-t pt-6" hidden={loading}>
		<QueueReminderSettings
			{workspaceID}
			{workspaceName}
			emailAvailable={preferencesQuery.data?.email_available}
			{notify}
		/>
	</div>
{/if}
