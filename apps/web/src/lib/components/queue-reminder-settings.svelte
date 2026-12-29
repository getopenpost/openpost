<script lang="ts">
	import {
		notificationQueryKeys,
		queueReminderSettingsQueryOptions
	} from '@openpost/query-catalog';
	import { createQuery } from '@tanstack/svelte-query';
	import { onDestroy, untrack } from 'svelte';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import FieldFeedback from '#lib/components/field-feedback.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getSettingsAutosave } from '#lib/settings-autosave.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import SettingSwitch from '#lib/components/setting-switch.svelte';
	import { Input } from '@openpost/ui/components/input';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { notificationQueryAPI } from '#lib/query/notifications.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { showToast } from '#lib/toast.ts';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';

	let {
		workspaceID,
		workspaceName,
		emailAvailable,
		notify = showToast
	}: {
		workspaceID: string;
		workspaceName: string;
		// Undefined while notification preferences are unknown; reminders stay read-only then.
		emailAvailable: boolean | undefined;
		notify?: typeof showToast;
	} = $props();

	type Settings = components['schemas']['QueueReminderSettings'];

	let lowRunwayEnabled = $state(false);
	let queueEmptiedEnabled = $state(false);
	let runwayDays = $state(7);
	let savedSnapshot = $state('');
	let appliedSettings: Settings | undefined;
	const autosave = getSettingsAutosave();
	let saving = $state(false);
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	let saveSequence = 0;
	let viewRevision = 0;
	let mutationWorkspaceID = '';
	const settingsQuery = createQuery(
		() => queueReminderSettingsQueryOptions(notificationQueryAPI, workspaceID),
		() => queryClient
	);
	const loading = $derived(settingsQuery.isPending && !settingsQuery.data);
	const error = $derived(
		settingsQuery.isError && !settingsQuery.data
			? toUserMessage(settingsQuery.error, m.notifications_queue_load_failed())
			: ''
	);
	const dirty = $derived(currentSnapshot() !== savedSnapshot);
	const runwayValid = $derived(Number.isInteger(runwayDays) && runwayDays >= 1 && runwayDays <= 30);

	onDestroy(() => {
		// Leaving right after a change still saves it. While a save is in flight the timer keeps
		// waiting for it, so the newer edits go last.
		if (!saving) flushPendingSave();
	});

	function currentSnapshot() {
		return JSON.stringify({ lowRunwayEnabled, queueEmptiedEnabled, runwayDays });
	}

	// Reminders save on their own shortly after each change.
	function scheduleSave() {
		clearTimeout(saveTimer);
		saveTimer = undefined;
		if (emailAvailable !== true) return;
		saveTimer = setTimeout(() => {
			// After the panel is left, the page may already show another workspace.
			if (workspaceID !== mutationWorkspaceID) return;
			if (saving) scheduleSave();
			else flushPendingSave();
		}, 400);
	}

	// Compares directly instead of reading `dirty`, which stops updating once the panel is left.
	function flushPendingSave() {
		if (saveTimer === undefined) return;
		clearTimeout(saveTimer);
		saveTimer = undefined;
		if (savedSnapshot && currentSnapshot() !== savedSnapshot && runwayValid)
			void (autosave ? autosave.track(save()) : save());
	}
	const reportInitialLoad = registerSettingsInitialLoad(
		SETTINGS_INITIAL_LOAD_PARTICIPANT.queueReminders
	);
	$effect(() => reportInitialLoad(loading));

	$effect(() => {
		const nextWorkspaceID = workspaceID;
		if (nextWorkspaceID === mutationWorkspaceID) return;
		untrack(() => {
			// These edits belong to the workspace being left.
			flushPendingSave();
			mutationWorkspaceID = nextWorkspaceID;
			viewRevision += 1;
			saving = false;
			savedSnapshot = '';
			appliedSettings = undefined;
		});
	});

	$effect(() => {
		const data = settingsQuery.data;
		if (!data || data === appliedSettings || (savedSnapshot && dirty)) return;
		untrack(() => applySettings(data));
	});

	function applySettings(settings: Settings) {
		appliedSettings = settings;
		lowRunwayEnabled = settings.low_runway_enabled;
		queueEmptiedEnabled = settings.queue_emptied_enabled;
		runwayDays = settings.runway_days;
		savedSnapshot = currentSnapshot();
	}

	async function save() {
		const sequence = ++saveSequence;
		const revision = viewRevision;
		const targetWorkspaceID = mutationWorkspaceID;
		const session = captureQueryMutationSession();
		saving = true;
		try {
			const {
				data,
				error: apiError,
				response
			} = await client.PUT('/notifications/queue-reminders/{workspace_id}', {
				params: { path: { workspace_id: targetWorkspaceID } },
				body: {
					low_runway_enabled: lowRunwayEnabled,
					queue_emptied_enabled: queueEmptiedEnabled,
					runway_days: runwayDays
				}
			});
			if (!settleQueryMutationSession(session, response)) return;
			if (apiError || !data) {
				if (viewIsCurrent(sequence, revision, targetWorkspaceID, session)) {
					notify(m.notifications_queue_save_failed(), 'error');
				}
				return;
			}
			const reconciled = await reconcileQueryMutation(queryClient, session, {
				cancel: [
					{ queryKey: notificationQueryKeys.queueReminders(targetWorkspaceID), exact: true }
				],
				reconcile: () => {
					if (sequence !== saveSequence) return;
					queryClient.setQueryData(notificationQueryKeys.queueReminders(targetWorkspaceID), data);
				}
			});
			if (!reconciled || !viewIsCurrent(sequence, revision, targetWorkspaceID, session)) return;
			const sent = JSON.stringify({
				lowRunwayEnabled: data.low_runway_enabled,
				queueEmptiedEnabled: data.queue_emptied_enabled,
				runwayDays: data.runway_days
			});
			// Keep edits made while this request was in flight; they save next.
			if (sent === currentSnapshot()) applySettings(data);
			else {
				appliedSettings = data;
				savedSnapshot = sent;
				scheduleSave();
			}
		} finally {
			if (sequence === saveSequence && revision === viewRevision) saving = false;
		}
	}

	function viewIsCurrent(
		sequence: number,
		revision: number,
		targetWorkspaceID: string,
		session: ReturnType<typeof captureQueryMutationSession>
	) {
		return (
			sequence === saveSequence &&
			revision === viewRevision &&
			targetWorkspaceID === workspaceID &&
			queryMutationSessionIsCurrent(session)
		);
	}
</script>

<section class="space-y-4" aria-label={m.notifications_queue_heading()}>
	<SectionHeader
		title={m.notifications_queue_heading()}
		description={m.notifications_queue_scope({ workspace: workspaceName })}
	/>

	{#if error}
		<InlineNotice tone="error" message={error}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={() => void settingsQuery.refetch()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else if settingsQuery.data}
		{#if emailAvailable === false}
			<p class="text-sm text-muted-foreground">{m.notifications_email_unavailable()}</p>
		{:else if !settingsQuery.data.activated}
			<p class="text-sm text-muted-foreground">{m.notifications_queue_inactive()}</p>
		{/if}

		<div class="divide-y">
			<div>
				<SettingSwitch
					id="queue-low-runway"
					label={m.notifications_queue_low_runway()}
					class="min-h-14 py-2"
					bind:checked={lowRunwayEnabled}
					disabled={emailAvailable !== true}
					onCheckedChange={scheduleSave}
				/>
				{#if lowRunwayEnabled && emailAvailable === true}
					<div class="pb-4">
						<div class="flex flex-wrap items-center gap-x-3 gap-y-2">
							<label class="text-sm" for="queue-runway-days">
								{m.notifications_queue_runway_days()}
							</label>
							<Input
								id="queue-runway-days"
								type="number"
								min="1"
								max="30"
								class="w-20 tabular-nums"
								aria-invalid={!runwayValid}
								aria-describedby="queue-runway-days-help"
								bind:value={runwayDays}
								oninput={scheduleSave}
							/>
						</div>
						<FieldFeedback
							id="queue-runway-days-help"
							class="data-[visible=true]:mt-2"
							error={runwayValid ? '' : m.notifications_queue_runway_range()}
							touched={true}
						/>
					</div>
				{/if}
			</div>
			<SettingSwitch
				id="queue-emptied"
				label={m.notifications_queue_emptied()}
				class="min-h-14 py-2"
				bind:checked={queueEmptiedEnabled}
				disabled={emailAvailable !== true}
				onCheckedChange={scheduleSave}
			/>
		</div>
	{/if}
</section>
