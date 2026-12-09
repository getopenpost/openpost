<script lang="ts">
	import * as Select from '#lib/components/ui/select/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import * as Collapsible from '#lib/components/ui/collapsible/index.ts';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import FieldFeedback from '#lib/components/field-feedback.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import QueueReminderSettings from '#lib/components/queue-reminder-settings.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getSettingsAutosave } from '#lib/settings-autosave.svelte.ts';
	import { onDestroy } from 'svelte';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { client } from '#lib/api/client.ts';
	import { postingSchedulesQueryOptions, schedulingQueryKeys } from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { getOptionalUnsavedChanges } from '#lib/unsaved-changes.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import {
		registerSettingsInitialLoad,
		SETTINGS_INITIAL_LOAD_PARTICIPANT
	} from '#lib/settings-initial-load.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { m } from '#lib/paraglide/messages.js';
	import {
		getTimezoneLabel,
		type PostingSchedule,
		type ScheduleRow
	} from '#lib/settings/settings-data.ts';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';

	const unsavedChanges = getOptionalUnsavedChanges();
	const weekdayFormatter = $derived(
		new Intl.DateTimeFormat(getLocaleTag(), { weekday: 'short', timeZone: 'UTC' })
	);
	const longWeekdayFormatter = $derived(
		new Intl.DateTimeFormat(getLocaleTag(), { weekday: 'long', timeZone: 'UTC' })
	);
	const autosave = getSettingsAutosave();
	let saving = $state(false);
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => {
		// Leaving right after a change still saves it.
		if (saveTimer === undefined) return;
		clearTimeout(saveTimer);
		if (!timeRangeInvalid && !intervalError && workspaceCtx.settingsDirty) void saveSettings();
	});
	const timeRangeInvalid = $derived(
		workspaceCtx.settings.slot_start_hour > workspaceCtx.settings.slot_end_hour
	);
	let loadedScheduleWorkspaceID = '';
	let scheduleRequestSequence = 0;
	let removeTimeDialogOpen = $state(false);
	let pendingTimeRow = $state.raw<ScheduleRow | null>(null);
	let scheduleMutationWorkspaceID = '';
	let scheduleMutationSequence = 0;

	interface ScheduleMutationView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceID: string;
	}

	function notify(message: string, tone: 'success' | 'error' = 'success') {
		showToast(message, tone);
	}

	function isCurrentWorkspace(workspaceID: string) {
		return workspaceCtx.currentWorkspace?.id === workspaceID;
	}

	function captureScheduleMutationView(): ScheduleMutationView | undefined {
		const workspaceID = workspaceCtx.currentWorkspace?.id;
		if (!workspaceID) return undefined;
		return {
			session: captureQueryMutationSession(),
			sequence: ++scheduleMutationSequence,
			workspaceID
		};
	}

	function scheduleMutationViewIsCurrent(view: ScheduleMutationView) {
		return (
			view.sequence === scheduleMutationSequence &&
			isCurrentWorkspace(view.workspaceID) &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	async function reconcileScheduleMutation(view: ScheduleMutationView) {
		const queryKey = schedulingQueryKeys.postingSchedules(view.workspaceID);
		return reconcileQueryMutation(queryClient, view.session, {
			cancel: [{ queryKey, exact: true }],
			invalidate: [{ queryKey, exact: true, refetchType: 'none' }]
		});
	}

	function localizedWeekday(dayIndex: number, format: 'short' | 'long' = 'short') {
		const date = new Date(Date.UTC(2026, 6, 5 + dayIndex));
		return (format === 'long' ? longWeekdayFormatter : weekdayFormatter).format(date);
	}

	function requestRemoveTimeRow(row: ScheduleRow) {
		pendingTimeRow = row;
		removeTimeDialogOpen = true;
	}

	async function confirmRemoveTimeRow(): Promise<DestructiveActionOutcome> {
		if (!pendingTimeRow) return { ok: false };
		const result = await removeTimeRow(pendingTimeRow);
		return result;
	}

	// Scheduling preferences save on their own shortly after each change.
	function scheduleSave() {
		clearTimeout(saveTimer);
		saveTimer = setTimeout(() => {
			saveTimer = undefined;
			if (saving) scheduleSave();
			else if (!timeRangeInvalid && !intervalError && workspaceCtx.settingsDirty)
				void saveSettings();
		}, 400);
	}

	async function saveSettings() {
		saving = true;
		const work = workspaceCtx.saveSettings({
			random_delay_minutes: workspaceCtx.settings.random_delay_minutes,
			slot_start_hour: workspaceCtx.settings.slot_start_hour,
			slot_end_hour: workspaceCtx.settings.slot_end_hour,
			slot_interval_minutes: workspaceCtx.settings.slot_interval_minutes
		});
		try {
			await (autosave ? autosave.track(work) : work);
		} catch (error) {
			notify(toUserMessage(error, m.workspace_settings_save_failed()), 'error');
		} finally {
			saving = false;
		}
	}

	function parseDurationInput(input: string): number | null {
		input = input.trim().toLowerCase();
		const direct = parseInt(input, 10);
		if (!isNaN(direct) && String(direct) === input && direct > 0) {
			return direct;
		}
		const hourMatch = input.match(/(\d+)\s*h/);
		const minMatch = input.match(/(\d+)\s*m/);
		let total = 0;
		if (hourMatch) total += parseInt(hourMatch[1], 10) * 60;
		if (minMatch) total += parseInt(minMatch[1], 10);
		if (total > 0) return total;
		return null;
	}

	let intervalInput = $state(String(workspaceCtx.settings.slot_interval_minutes));
	let intervalError = $state('');
	let intervalTouched = $state(false);

	function handleIntervalChange(value: string) {
		intervalTouched = true;
		intervalInput = value;
		const parsed = parseDurationInput(value);
		if (parsed !== null && parsed >= 1 && parsed <= 180) {
			intervalError = '';
			workspaceCtx.settings.slot_interval_minutes = parsed;
			scheduleSave();
		} else {
			intervalError = m.settings_interval_invalid();
		}
	}

	let schedules = $state<PostingSchedule[]>([]);
	let loadingSchedules = $state(false);
	let scheduleError = $state('');
	let scheduleDataReady = $state(false);
	const reportInitialLoad = registerSettingsInitialLoad(SETTINGS_INITIAL_LOAD_PARTICIPANT.schedule);
	$effect(() => {
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		// Load-state reads stay unconditional so the effect keeps tracking them even
		// when the scope term short-circuits; otherwise the boundary never settles.
		const waitingForSchedules = loadingSchedules && !scheduleDataReady;
		reportInitialLoad(
			Boolean(
				workspaceID &&
				!scheduleError &&
				(loadedScheduleWorkspaceID !== workspaceID || waitingForSchedules)
			)
		);
	});
	let showSuggestSchedule = $state(false);
	let suggestedPostsPerDay = $state(3);
	let generatingSchedule = $state(false);
	let newTimeInput = $state('09:00');
	let newTimeError = $state('');
	let newTimeDays = $state<number[]>([1, 2, 3, 4, 5]);
	let savedScheduleDraft = $state(JSON.stringify({ time: '09:00', days: [1, 2, 3, 4, 5] }));
	const scheduleDraftDirty = $derived(scheduleDraftSnapshot() !== savedScheduleDraft);

	function scheduleDraftSnapshot() {
		return JSON.stringify({ time: newTimeInput, days: newTimeDays });
	}

	const dayOrder = $derived.by(() => {
		const start = workspaceCtx.settings.week_start === 0 ? 0 : 1;
		return Array.from({ length: 7 }, (_, index) => (start + index) % 7);
	});

	const scheduleRows = $derived.by(() => {
		const rows: Record<string, ScheduleRow> = {};
		for (const schedule of schedules) {
			const key = `${schedule.local_hour}:${schedule.local_minute}`;
			if (!rows[key]) {
				rows[key] = {
					key,
					local_hour: schedule.local_hour,
					local_minute: schedule.local_minute,
					label: schedule.label ?? '',
					days: {}
				};
			}
			const row = rows[key];
			row.days[schedule.local_day_of_week] = schedule;
			if (!row.label && schedule.label) {
				row.label = schedule.label;
			}
		}
		return Object.values(rows).sort(
			(a, b) => a.local_hour * 60 + a.local_minute - (b.local_hour * 60 + b.local_minute)
		);
	});

	async function loadSchedules(
		workspaceID = workspaceCtx.currentWorkspace?.id ?? '',
		force = false
	) {
		if (!workspaceID) return;
		if (!isCurrentWorkspace(workspaceID)) return;
		const requestSequence = ++scheduleRequestSequence;
		const workspaceChanged = loadedScheduleWorkspaceID !== workspaceID;
		loadedScheduleWorkspaceID = workspaceID;
		loadingSchedules = true;
		scheduleError = '';
		if (workspaceChanged) {
			schedules = [];
			scheduleDataReady = false;
		}
		try {
			const options = postingSchedulesQueryOptions(schedulingQueryAPI, workspaceID);
			const cached = queryClient.getQueryData<PostingSchedule[]>(options.queryKey);
			if (cached !== undefined && isCurrentWorkspace(workspaceID)) {
				schedules = cached;
				scheduleDataReady = true;
			}
			if (force) {
				await queryClient.invalidateQueries({
					queryKey: options.queryKey,
					exact: true,
					refetchType: 'none'
				});
			}
			const data = await queryClient.query(options);
			if (requestSequence !== scheduleRequestSequence || !isCurrentWorkspace(workspaceID)) return;
			schedules = data;
			scheduleDataReady = true;
		} catch (e) {
			if (requestSequence !== scheduleRequestSequence || !isCurrentWorkspace(workspaceID)) return;
			scheduleError = toUserMessage(e, m.settings_schedule_load_failed());
		} finally {
			if (requestSequence === scheduleRequestSequence) loadingSchedules = false;
		}
	}

	function parseClockInput(value: string): { hour: number; minute: number } | null {
		const match = value.trim().match(/^(\d{1,2}):(\d{2})$/);
		if (!match) return null;
		const hour = Number(match[1]);
		const minute = Number(match[2]);
		if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
		return { hour, minute };
	}

	async function createSchedule(
		workspaceID: string,
		dayOfWeek: number,
		localHour: number,
		localMinute: number
	) {
		const { error: err } = await client.POST('/posting-schedules', {
			body: {
				workspace_id: workspaceID,
				local_day_of_week: dayOfWeek,
				local_hour: localHour,
				local_minute: localMinute,
				day_of_week: 0,
				utc_hour: 0,
				utc_minute: 0,
				label: ''
			}
		});
		if (err) throw new Error(err.detail || m.settings_action_failed(), { cause: err });
	}

	async function addTimeRow() {
		const parsed = parseClockInput(newTimeInput);
		if (!parsed) {
			newTimeError = m.settings_time_format_invalid();
			return;
		}
		if (newTimeDays.length === 0) {
			newTimeError = m.settings_time_day_required();
			return;
		}
		const workspaceID = workspaceCtx.currentWorkspace?.id;
		if (!workspaceID || !workspaceCtx.settingsReady) {
			newTimeError = m.settings_workspace_load_failed();
			return;
		}
		newTimeError = '';
		try {
			let added = false;
			for (const day of newTimeDays) {
				const exists = schedules.some(
					(schedule) =>
						schedule.local_day_of_week === day &&
						schedule.local_hour === parsed.hour &&
						schedule.local_minute === parsed.minute
				);
				if (!exists) {
					await createSchedule(workspaceID, day, parsed.hour, parsed.minute);
					added = true;
				}
			}
			if (isCurrentWorkspace(workspaceID)) {
				await loadSchedules(workspaceID, true);
				savedScheduleDraft = scheduleDraftSnapshot();
				if (added) notify(m.settings_time_added());
				else showToast(m.settings_time_already_exists());
			}
		} catch (e) {
			notify(toUserMessage(e, m.settings_schedule_update_failed()), 'error');
		}
	}

	async function deleteSchedule(id: string) {
		const view = captureScheduleMutationView();
		if (!view) return;
		try {
			const { error: err, response } = await client.DELETE('/posting-schedules/{id}', {
				params: { path: { id } }
			});
			settleQueryMutationSession(view.session, response);
			if (err) throw new Error(err.detail || m.settings_action_failed(), { cause: err });
			const reconciled = await reconcileScheduleMutation(view);
			if (!reconciled || !scheduleMutationViewIsCurrent(view)) return;
			await loadSchedules(view.workspaceID);
			if (!scheduleMutationViewIsCurrent(view)) return;
			if (autosave) autosave.markSaved();
			else notify(m.settings_schedule_deleted());
		} catch (e) {
			if (!scheduleMutationViewIsCurrent(view)) return;
			notify(toUserMessage(e, m.settings_schedule_update_failed()), 'error');
		}
	}

	async function toggleScheduleCell(row: ScheduleRow, dayOfWeek: number) {
		try {
			const existing = row.days[dayOfWeek];
			if (existing) {
				await deleteSchedule(existing.id);
				return;
			}
			const workspaceID = workspaceCtx.currentWorkspace?.id;
			if (!workspaceID || !workspaceCtx.settingsReady) return;
			await createSchedule(workspaceID, dayOfWeek, row.local_hour, row.local_minute);
			if (isCurrentWorkspace(workspaceID)) {
				await loadSchedules(workspaceID, true);
				if (autosave) autosave.markSaved();
				else notify(m.settings_schedule_updated());
			}
		} catch (e) {
			notify(toUserMessage(e, m.settings_schedule_update_failed()), 'error');
		}
	}

	async function removeTimeRow(row: ScheduleRow): Promise<DestructiveActionOutcome> {
		const view = captureScheduleMutationView();
		if (!view) return { ok: false };
		const targets = Object.values(row.days).filter((schedule): schedule is PostingSchedule =>
			Boolean(schedule)
		);
		let failure: unknown;
		try {
			const { error: err, response } = await client.POST('/posting-schedules/batch-delete', {
				body: { workspace_id: view.workspaceID, ids: targets.map((schedule) => schedule.id) }
			});
			settleQueryMutationSession(view.session, response);
			if (err) throw new Error(err.detail || m.settings_action_failed(), { cause: err });
		} catch (error) {
			failure = error;
		}

		const reconciled = await reconcileScheduleMutation(view);
		if (!reconciled || !scheduleMutationViewIsCurrent(view)) return { ok: false };
		await loadSchedules(view.workspaceID);
		if (!scheduleMutationViewIsCurrent(view)) return { ok: false };
		if (failure) {
			return {
				ok: false,
				message: toUserMessage(failure, m.settings_schedule_update_failed())
			};
		}
		return { ok: true, successMessage: m.settings_time_removed() };
	}

	function toggleNewDay(dayOfWeek: number) {
		if (newTimeDays.includes(dayOfWeek)) {
			newTimeDays = newTimeDays.filter((value) => value !== dayOfWeek);
			return;
		}
		newTimeDays = [...newTimeDays, dayOfWeek].sort((a, b) => a - b);
	}

	let replaceConfirmOpen = $state(false);
	// A pattern fills the chosen days and replaces current times, so ask first when there are any.
	function requestSuggestedSchedule() {
		if (newTimeDays.length === 0) {
			newTimeError = m.settings_time_day_required();
			return;
		}
		if (schedules.length) replaceConfirmOpen = true;
		else void generateSuggestedSchedule();
	}

	async function generateSuggestedSchedule(): Promise<DestructiveActionOutcome> {
		const workspaceID = workspaceCtx.currentWorkspace?.id;
		if (!workspaceID || !workspaceCtx.settingsReady) return { ok: false };
		generatingSchedule = true;
		try {
			const { error: err } = await client.POST('/posting-schedules/suggest', {
				body: {
					workspace_id: workspaceID,
					posts_per_day: suggestedPostsPerDay,
					days: newTimeDays,
					replace: true
				}
			});
			if (err) throw new Error(err.detail || m.settings_action_failed(), { cause: err });
			showSuggestSchedule = false;
			if (isCurrentWorkspace(workspaceID)) {
				await loadSchedules(workspaceID, true);
				notify(
					suggestedPostsPerDay === 1
						? m.settings_schedule_generated_one()
						: m.settings_schedule_generated({ count: suggestedPostsPerDay })
				);
			}
			return { ok: true };
		} catch (e) {
			const message = toUserMessage(e, m.settings_schedule_update_failed());
			if (!replaceConfirmOpen) notify(message, 'error');
			return { ok: false, message };
		} finally {
			generatingSchedule = false;
		}
	}

	function formatTime(hour: number, minute: number): string {
		return new Date(Date.UTC(2024, 0, 1, hour, minute)).toLocaleTimeString(getLocaleTag(), {
			hour: 'numeric',
			minute: '2-digit',
			timeZone: 'UTC'
		});
	}

	$effect(() => {
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		if (scheduleMutationWorkspaceID !== workspaceID) {
			scheduleMutationWorkspaceID = workspaceID;
			scheduleMutationSequence += 1;
			pendingTimeRow = null;
			removeTimeDialogOpen = false;
		}
		if (workspaceID && loadedScheduleWorkspaceID !== workspaceID) void loadSchedules(workspaceID);
	});

	$effect(() => {
		intervalInput = String(workspaceCtx.settings.slot_interval_minutes);
		intervalError = '';
	});

	const isAdmin = $derived(workspaceCtx.currentWorkspace?.role === 'admin');

	$effect(() => {
		unsavedChanges?.set('schedule-settings', scheduleDraftDirty, m.settings_unsaved_changes());
		return () => unsavedChanges?.clear('schedule-settings');
	});
</script>

{#if !isAdmin}
	<InlineNotice tone="info" message={m.settings_workspace_admin_only()} class="mb-6" />
{/if}
<!-- A disabled fieldset makes every control read-only for non-admins; it keeps
the parent's section rhythm because display: contents would drop it. -->
<fieldset disabled={!isAdmin} class="m-0 min-w-0 space-y-6 border-0 p-0">
	<section id="posting-schedule" class="scroll-mt-24">
		<SectionHeader title={m.settings_weekly_times()} class="mb-4">
			{#snippet actions()}
				<Button
					onclick={() => (showSuggestSchedule = !showSuggestSchedule)}
					variant="outline"
					size="sm"
				>
					<ThemeIcon role="sparkles" class="me-2 h-4 w-4" />
					{m.settings_suggest_pattern()}
				</Button>
			{/snippet}
		</SectionHeader>

		<div class="mb-6 space-y-2">
			<div class="flex flex-wrap items-end gap-3">
				<div class="grid gap-2">
					<label class="text-sm font-medium" for="new-time">{m.settings_add_time_row()}</label>
					<Input id="new-time" bind:value={newTimeInput} type="time" step="900" class="w-36" />
				</div>
				<div class="grid gap-2">
					<span id="new-time-days" class="text-sm font-medium">{m.settings_active_days()}</span>
					<div
						role="group"
						aria-labelledby="new-time-days"
						class="flex overflow-hidden rounded-md border"
					>
						{#each dayOrder as dayIndex (dayIndex)}
							<button
								type="button"
								class={[
									'flex h-11 min-w-11 items-center justify-center border-e px-2 text-sm last:border-e-0 focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:h-[var(--theme-control-height)]',
									newTimeDays.includes(dayIndex)
										? 'bg-navigation-active font-medium text-foreground'
										: 'text-muted-foreground hover:bg-navigation-hover/50'
								]}
								aria-pressed={newTimeDays.includes(dayIndex)}
								aria-label={localizedWeekday(dayIndex, 'long')}
								onclick={() => toggleNewDay(dayIndex)}
							>
								{localizedWeekday(dayIndex)}
							</button>
						{/each}
					</div>
				</div>
				<Button variant="outline" onclick={addTimeRow}>
					<ThemeIcon role="add" class="size-4" />
					{m.settings_add_time()}
				</Button>
			</div>
			{#if newTimeError}
				<p class="text-xs text-destructive" role="status">{newTimeError}</p>
			{:else}
				<p class="text-xs text-muted-foreground">
					{m.settings_new_rows_timezone({
						timezone: getTimezoneLabel(workspaceCtx.settings.timezone, getLocaleTag())
					})}
				</p>
			{/if}
		</div>

		{#if showSuggestSchedule}
			<div class="mb-4 rounded-xl border bg-background p-4">
				<div class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
					<div class="space-y-2">
						<label class="text-sm font-medium" for="posts-per-day"
							>{m.settings_suggested_posts_day()}</label
						>
						<p class="text-xs text-muted-foreground">
							{m.settings_suggest_uses_days({
								days: dayOrder
									.filter((day) => newTimeDays.includes(day))
									.map((day) => localizedWeekday(day))
									.join(', ')
							})}
						</p>
						<Select.Root
							type="single"
							value={String(suggestedPostsPerDay)}
							onValueChange={(v) => (suggestedPostsPerDay = Number(v))}
						>
							<Select.Trigger id="posts-per-day" class="w-28">
								{suggestedPostsPerDay}
							</Select.Trigger>
							<Select.Content class="max-h-60 overflow-y-auto">
								{#each Array.from({ length: 10 }, (_, i) => i + 1) as n (n)}
									<Select.Item value={String(n)}>{n}</Select.Item>
								{/each}
							</Select.Content>
						</Select.Root>
					</div>
					<div class="flex gap-2">
						<Button onclick={() => (showSuggestSchedule = false)} variant="outline" size="sm"
							>{m.common_cancel()}</Button
						>
						<AsyncActionButton
							label={m.common_generate()}
							pendingLabel={m.common_generate()}
							size="sm"
							state={generatingSchedule ? 'pending' : 'idle'}
							disabled={generatingSchedule}
							onclick={requestSuggestedSchedule}
						/>
					</div>
				</div>
			</div>
		{/if}

		{#if scheduleError}
			<InlineNotice tone="error" message={scheduleError} class="mb-4">
				{#snippet actions()}
					<Button
						variant="outline"
						size="sm"
						onclick={() => void loadSchedules(workspaceCtx.currentWorkspace?.id ?? '', true)}
						disabled={loadingSchedules}
					>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if loadingSchedules && !scheduleDataReady}
			<PageLoading layout="list" label={m.common_loading()} items={3} />
		{:else if scheduleDataReady && scheduleRows.length === 0}
			<EmptyState
				themeIconRole="calendar"
				title={m.settings_no_posting_times()}
				variant="muted"
				size="sm"
				headingLevel={3}
			/>
		{:else if scheduleDataReady}
			<div class="space-y-3 xl:hidden">
				{#each scheduleRows as row (row.key)}
					<div class="rounded-xl border bg-card p-4">
						<div class="mb-3 flex items-start justify-between gap-3">
							<div>
								<div class="font-medium">{formatTime(row.local_hour, row.local_minute)}</div>
								{#if row.label}
									<div class="text-xs text-muted-foreground">{row.label}</div>
								{/if}
							</div>
							<Button
								variant="ghost"
								size="icon-sm"
								onclick={() => requestRemoveTimeRow(row)}
								aria-label={m.settings_remove_time_row({
									time: formatTime(row.local_hour, row.local_minute)
								})}
							>
								<ThemeIcon role="delete" class="size-4" />
							</Button>
						</div>
						<div
							class="grid grid-cols-2 gap-2 sm:grid-cols-4"
							role="group"
							aria-label={formatTime(row.local_hour, row.local_minute)}
						>
							{#each dayOrder as dayIndex (`mobile-${row.key}-${dayIndex}`)}
								<label class="flex min-h-11 items-center gap-2 rounded-md border px-3 py-2 text-sm">
									<Checkbox
										checked={Boolean(row.days[dayIndex])}
										onCheckedChange={() => toggleScheduleCell(row, dayIndex)}
									/>
									<span>{localizedWeekday(dayIndex)}</span>
								</label>
							{/each}
						</div>
					</div>
				{/each}
			</div>

			<div class="hidden overflow-x-auto rounded-xl border xl:block">
				<div class="min-w-[680px]">
					<div class="grid grid-cols-[120px_repeat(7,minmax(56px,1fr))_52px] border-b bg-muted/30">
						<div class="px-4 py-3 text-xs font-semibold text-muted-foreground">
							{m.batch_time()}
						</div>
						{#each dayOrder as dayIndex (dayIndex)}
							<div class="px-2 py-3 text-center text-xs font-semibold text-muted-foreground">
								{localizedWeekday(dayIndex)}
							</div>
						{/each}
						<div class="px-2 py-3"></div>
					</div>

					{#each scheduleRows as row (row.key)}
						<div
							class="grid grid-cols-[120px_repeat(7,minmax(56px,1fr))_52px] border-b last:border-b-0"
						>
							<div class="px-4 py-3">
								<div class="font-medium">{formatTime(row.local_hour, row.local_minute)}</div>
								{#if row.label}
									<div class="text-xs text-muted-foreground">{row.label}</div>
								{/if}
							</div>
							{#each dayOrder as dayIndex (`${row.key}-${dayIndex}`)}
								<div class="flex items-center justify-center px-2 py-3">
									<Checkbox
										checked={Boolean(row.days[dayIndex])}
										onCheckedChange={() => toggleScheduleCell(row, dayIndex)}
										aria-label={m.settings_toggle_schedule_cell({
											day: localizedWeekday(dayIndex, 'long'),
											time: formatTime(row.local_hour, row.local_minute)
										})}
									/>
								</div>
							{/each}
							<div class="flex items-center justify-center px-2 py-3">
								<Button
									variant="ghost"
									size="icon"
									class="h-8 w-8"
									onclick={() => requestRemoveTimeRow(row)}
									aria-label={m.settings_remove_time_row({
										time: formatTime(row.local_hour, row.local_minute)
									})}
								>
									<ThemeIcon role="delete" class="h-4 w-4" />
								</Button>
							</div>
						</div>
					{/each}
				</div>
			</div>
		{/if}
	</section>

	<Collapsible.Root class="rounded-lg border">
		<Collapsible.Trigger
			class="group flex min-h-14 w-full items-center gap-3 rounded-lg px-4 py-3 text-start transition-colors hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
		>
			<span class="min-w-0 flex-1">
				<span class="block text-sm font-medium">{m.common_more_options()}</span>
				<span class="block text-sm text-muted-foreground">
					{m.settings_schedule_more_options_help()}
				</span>
			</span>
			<ThemeIcon
				role="chevron-down"
				class="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180"
			/>
		</Collapsible.Trigger>
		<Collapsible.Content class="space-y-6 border-t p-4">
			<div class="space-y-2">
				<label class="text-sm font-medium" for="random-delay">{m.settings_time_variation()}</label>
				<Select.Root
					type="single"
					value={String(workspaceCtx.settings.random_delay_minutes)}
					onValueChange={(v) => {
						workspaceCtx.settings.random_delay_minutes = Number(v);
						scheduleSave();
					}}
				>
					<Select.Trigger id="random-delay" class="w-full sm:w-64">
						{#if workspaceCtx.settings.random_delay_minutes === 0}
							{m.settings_no_delay()}
						{:else}
							±{m.common_minutes({
								minutes: workspaceCtx.settings.random_delay_minutes
							})}
						{/if}
					</Select.Trigger>
					<Select.Content>
						<Select.Item value="0">{m.settings_no_delay()}</Select.Item>
						{#each [5, 10, 15, 30, 45] as delay (delay)}
							<Select.Item value={String(delay)}
								>±{m.common_minutes({ minutes: delay })}</Select.Item
							>
						{/each}
						<Select.Item value="60">±{m.common_1_hour()}</Select.Item>
					</Select.Content>
				</Select.Root>
			</div>

			<div class="space-y-3">
				<h3 class="text-sm font-medium">{m.settings_time_picker_range()}</h3>
				<div class="grid gap-4 sm:grid-cols-3">
					<div class="space-y-2">
						<label class="text-sm font-medium" for="start-time">{m.settings_start_time()}</label>
						<Select.Root
							type="single"
							value={String(workspaceCtx.settings.slot_start_hour)}
							onValueChange={(v) => {
								workspaceCtx.settings.slot_start_hour = Number(v);
								scheduleSave();
							}}
						>
							<Select.Trigger
								id="start-time"
								class="w-full"
								aria-invalid={timeRangeInvalid}
								aria-describedby="time-range-error"
							>
								{workspaceCtx.settings.slot_start_hour.toString().padStart(2, '0')}:00
							</Select.Trigger>
							<Select.Content class="max-h-60 overflow-y-auto">
								{#each Array.from({ length: 24 }, (_, i) => i) as hour (hour)}
									<Select.Item value={String(hour)}
										>{hour.toString().padStart(2, '0')}:00</Select.Item
									>
								{/each}
							</Select.Content>
						</Select.Root>
					</div>
					<div class="space-y-2">
						<label class="text-sm font-medium" for="end-time">{m.settings_end_time()}</label>
						<Select.Root
							type="single"
							value={String(workspaceCtx.settings.slot_end_hour)}
							onValueChange={(v) => {
								workspaceCtx.settings.slot_end_hour = Number(v);
								scheduleSave();
							}}
						>
							<Select.Trigger
								id="end-time"
								class="w-full"
								aria-invalid={timeRangeInvalid}
								aria-describedby="time-range-error"
							>
								{workspaceCtx.settings.slot_end_hour.toString().padStart(2, '0')}:00
							</Select.Trigger>
							<Select.Content class="max-h-60 overflow-y-auto">
								{#each Array.from({ length: 24 }, (_, i) => i) as hour (hour)}
									<Select.Item value={String(hour)}
										>{hour.toString().padStart(2, '0')}:00</Select.Item
									>
								{/each}
							</Select.Content>
						</Select.Root>
					</div>
					<div class="space-y-2">
						<label class="text-sm font-medium" for="interval">{m.settings_interval()}</label>
						<Input
							id="interval"
							type="text"
							value={intervalInput}
							oninput={(e) => handleIntervalChange((e.target as HTMLInputElement).value)}
							placeholder={m.settings_interval_placeholder()}
							class={intervalError ? 'border-destructive' : ''}
							onblur={() => (intervalTouched = true)}
							aria-invalid={Boolean(intervalError)}
							aria-describedby="interval-error"
						/>
						<FieldFeedback id="interval-error" error={intervalError} touched={intervalTouched} />
					</div>
				</div>
				<FieldFeedback
					id="time-range-error"
					error={timeRangeInvalid ? m.settings_time_range_invalid() : ''}
					touched={true}
				/>
			</div>
		</Collapsible.Content>
	</Collapsible.Root>
</fieldset>

{#if workspaceCtx.currentWorkspace?.can_edit}
	<div class="mt-10">
		<QueueReminderSettings workspaceID={workspaceCtx.currentWorkspace.id} />
	</div>
{/if}

<DestructiveConfirmDialog
	bind:open={replaceConfirmOpen}
	title={m.settings_replace_times_title()}
	description={m.settings_replace_times_body({ count: schedules.length })}
	confirmLabel={m.settings_replace_times_confirm()}
	onConfirm={generateSuggestedSchedule}
/>

<DestructiveConfirmDialog
	bind:open={removeTimeDialogOpen}
	title={pendingTimeRow
		? m.settings_remove_time_title({
				time: formatTime(pendingTimeRow.local_hour, pendingTimeRow.local_minute)
			})
		: ''}
	description={m.settings_remove_time_body()}
	confirmLabel={m.common_remove()}
	onConfirm={confirmRemoveTimeRow}
/>
