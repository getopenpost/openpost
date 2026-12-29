<script lang="ts">
	import * as Select from '@openpost/ui/components/select';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Input } from '@openpost/ui/components/input';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import FieldFeedback from '#lib/components/field-feedback.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import SectionHeader from '#lib/components/section-header.svelte';
	import SettingGroup from '#lib/components/setting-group.svelte';
	import SettingRow from '#lib/components/setting-row.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { getSettingsAutosave } from '#lib/settings-autosave.svelte.ts';
	import { onDestroy, untrack } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import AsyncActionButton from '#lib/components/async-action-button.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { client } from '#lib/api/client.ts';
	import { postingSchedulesQueryOptions, schedulingQueryKeys } from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import {
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { runScopedMutation, throwIfProblem } from '#lib/query/run-mutation.ts';
	import { formatClockHour, formatWallClockTime } from '#lib/relative-time.ts';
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
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	const unsavedChanges = getOptionalUnsavedChanges();
	const weekdayFormatter = $derived(
		new Intl.DateTimeFormat(getLocaleTag(), { weekday: 'short', timeZone: 'UTC' })
	);
	const longWeekdayFormatter = $derived(
		new Intl.DateTimeFormat(getLocaleTag(), { weekday: 'long', timeZone: 'UTC' })
	);
	const autosave = getSettingsAutosave();
	type ScheduleSettings = Pick<
		typeof workspaceCtx.settings,
		'random_delay_minutes' | 'slot_start_hour' | 'slot_end_hour' | 'slot_interval_minutes'
	>;
	// Changes the server does not have yet. They belong to one workspace and save one request at a
	// time, because the store writes back what it sent and would undo a change made meanwhile.
	let edits: Partial<ScheduleSettings> = {};
	let editsWorkspaceID = '';
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	let saves = Promise.resolve(true);

	// A workspace switch waits for the last change, also one made just before leaving this page.
	const releaseSwitchGuard = workspaceCtx.registerWorkspaceSwitchGuard(finishEdits);
	onDestroy(() => void finishEdits().finally(releaseSwitchGuard));
	const hourFields = $derived([
		{ key: 'slot_start_hour', id: 'start-time', label: m.settings_start_time() },
		{ key: 'slot_end_hour', id: 'end-time', label: m.settings_end_time() }
	] as const);

	function delayLabel(minutes: number) {
		if (!minutes) return m.settings_no_delay();
		return `±${minutes === 60 ? m.common_1_hour() : m.common_minutes({ minutes })}`;
	}

	const timeRangeInvalid = $derived(hoursReversed());
	let loadedScheduleWorkspaceID = '';
	let scheduleRequestSequence = 0;
	let removeTimeDialogOpen = $state(false);
	let pendingTimeRow = $state.raw<ScheduleRow | null>(null);
	let dialogWorkspaceID = '';
	// Checkboxes whose change is on its way, with the value they will have.
	const pendingCells = new SvelteMap<string, boolean>();

	function notify(message: string, tone: 'success' | 'error' = 'success') {
		showToast(message, tone);
	}

	function isCurrentWorkspace(workspaceID: string) {
		return workspaceCtx.currentWorkspace?.id === workspaceID;
	}

	function settle(
		session: QueryMutationSession,
		result: { error?: unknown; response: Response }
	): void {
		settleQueryMutationSession(session, result.response);
		throwIfProblem(result, m.settings_action_failed());
	}

	/**
	 * Runs one change to the posting times, then reads them again. A change that
	 * failed part way still changed something, so the read follows either way.
	 */
	function changeTimes(
		change: (workspaceID: string, session: QueryMutationSession) => Promise<void>
	) {
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		return runScopedMutation({
			context: m.settings_schedule_update_failed(),
			isCurrent: () => isCurrentWorkspace(workspaceID),
			run: async ({ session }) => {
				try {
					await change(workspaceID, session);
				} finally {
					const queryKey = schedulingQueryKeys.postingSchedules(workspaceID);
					await reconcileQueryMutation(queryClient, session, {
						cancel: [{ queryKey, exact: true }],
						invalidate: [
							{ queryKey, exact: true, refetchType: 'none' },
							{ queryKey: schedulingQueryKeys.freePostingTimesRoot(workspaceID) }
						]
					});
					await loadSchedules(workspaceID);
				}
			}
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
		return removeTimeRow(pendingTimeRow);
	}

	// Scheduling preferences save on their own shortly after each change.
	function edit(change: Partial<ScheduleSettings>) {
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		if (editsWorkspaceID !== workspaceID) edits = {};
		editsWorkspaceID = workspaceID;
		Object.assign(edits, change);
		Object.assign(workspaceCtx.settings, change);
		clearTimeout(saveTimer);
		saveTimer = setTimeout(() => void saveEdits(), 400);
	}

	/** Saves the waiting changes once any save already running ends. False when they were refused. */
	function saveEdits(): Promise<boolean> {
		clearTimeout(saveTimer);
		return (saves = saves.then(sendEdits));
	}

	async function sendEdits(): Promise<boolean> {
		const workspaceID = editsWorkspaceID;
		if (hoursReversed() || !Object.keys(edits).length || !isCurrentWorkspace(workspaceID))
			return true;
		const sent = edits;
		edits = {};
		try {
			const work = workspaceCtx.saveSettings(sent);
			await (autosave ? autosave.track(work) : work);
			// The store skips this while a workspace switch is being decided.
			if (isCurrentWorkspace(workspaceID))
				workspaceCtx.savedSettings = { ...workspaceCtx.savedSettings, ...sent };
			return true;
		} catch (error) {
			notify(toUserMessage(error, m.workspace_settings_save_failed()), 'error');
			return false;
		} finally {
			if (isCurrentWorkspace(workspaceID)) showSavedAndEdited();
		}
	}

	/** What the server has, with the changes still waiting on top. */
	function showSavedAndEdited() {
		const { random_delay_minutes, slot_start_hour, slot_end_hour, slot_interval_minutes } =
			workspaceCtx.savedSettings;
		Object.assign(
			workspaceCtx.settings,
			{ random_delay_minutes, slot_start_hour, slot_end_hour, slot_interval_minutes },
			edits
		);
	}

	// Read directly while leaving: a derived value no longer updates once its component is gone.
	function hoursReversed() {
		return workspaceCtx.settings.slot_start_hour > workspaceCtx.settings.slot_end_hour;
	}

	/** Hours left the wrong way round cannot be saved, so leaving drops them and saves the rest. */
	function finishEdits(): Promise<boolean> {
		if (hoursReversed()) {
			delete edits.slot_start_hour;
			delete edits.slot_end_hour;
			showSavedAndEdited();
		}
		return saveEdits();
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

	function handleIntervalChange(value: string) {
		intervalInput = value;
		const parsed = parseDurationInput(value);
		if (parsed !== null && parsed >= 1 && parsed <= 180) {
			intervalError = '';
			edit({ slot_interval_minutes: parsed });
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
		session: QueryMutationSession,
		dayOfWeek: number,
		localHour: number,
		localMinute: number
	) {
		settle(
			session,
			await client.POST('/posting-schedules', {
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
			})
		);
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
		if (!workspaceCtx.settingsReady) {
			newTimeError = m.settings_workspace_load_failed();
			return;
		}
		newTimeError = '';
		const missingDays = newTimeDays.filter(
			(day) =>
				!schedules.some(
					(schedule) =>
						schedule.local_day_of_week === day &&
						schedule.local_hour === parsed.hour &&
						schedule.local_minute === parsed.minute
				)
		);
		if (missingDays.length === 0) {
			savedScheduleDraft = scheduleDraftSnapshot();
			showToast(m.settings_time_already_exists());
			return;
		}
		const result = await changeTimes(async (workspaceID, session) => {
			for (const day of missingDays)
				await createSchedule(workspaceID, session, day, parsed.hour, parsed.minute);
		});
		if (result.ok) {
			savedScheduleDraft = scheduleDraftSnapshot();
			notify(m.settings_time_added());
		} else if (result.current) notify(result.message, 'error');
	}

	function cellKey(row: ScheduleRow, dayOfWeek: number) {
		return [workspaceCtx.currentWorkspace?.id, row.key, dayOfWeek].join(':');
	}

	async function toggleScheduleCell(row: ScheduleRow, dayOfWeek: number) {
		const key = cellKey(row, dayOfWeek);
		if (pendingCells.has(key) || !workspaceCtx.settingsReady) return;
		const existing = row.days[dayOfWeek];
		pendingCells.set(key, !existing);
		const result = await changeTimes(async (workspaceID, session) => {
			if (!existing)
				return createSchedule(workspaceID, session, dayOfWeek, row.local_hour, row.local_minute);
			settle(
				session,
				await client.DELETE('/posting-schedules/{id}', { params: { path: { id: existing.id } } })
			);
		});
		pendingCells.delete(key);
		if (result.ok) {
			if (autosave) autosave.markSaved();
			else notify(existing ? m.settings_time_removed() : m.settings_time_added());
		} else if (result.current) notify(result.message, 'error');
	}

	async function removeTimeRow(row: ScheduleRow): Promise<DestructiveActionOutcome> {
		const ids = Object.values(row.days).flatMap((schedule) => (schedule ? [schedule.id] : []));
		const result = await changeTimes(async (workspaceID, session) =>
			settle(
				session,
				await client.POST('/posting-schedules/batch-delete', {
					body: { workspace_id: workspaceID, ids }
				})
			)
		);
		return result.ok ? { ok: true, successMessage: m.settings_time_removed() } : result;
	}

	function toggleNewDay(dayOfWeek: number) {
		if (newTimeDays.includes(dayOfWeek)) {
			newTimeDays = newTimeDays.filter((value) => value !== dayOfWeek);
			return;
		}
		if (!newTimeDays.length) newTimeError = '';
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
		if (generatingSchedule || !workspaceCtx.settingsReady) return { ok: false };
		const count = suggestedPostsPerDay;
		generatingSchedule = true;
		const result = await changeTimes(async (workspaceID, session) =>
			settle(
				session,
				await client.POST('/posting-schedules/suggest', {
					body: {
						workspace_id: workspaceID,
						posts_per_day: count,
						days: newTimeDays,
						replace: true
					}
				})
			)
		);
		generatingSchedule = false;
		if (!result.ok) {
			if (result.current && !replaceConfirmOpen) notify(result.message, 'error');
			return result;
		}
		showSuggestSchedule = false;
		savedScheduleDraft = scheduleDraftSnapshot();
		notify(
			count === 1 ? m.settings_schedule_generated_one() : m.settings_schedule_generated({ count })
		);
		return { ok: true };
	}

	function formatTime(hour: number, minute: number): string {
		return formatWallClockTime(`${hour}:${String(minute).padStart(2, '0')}`);
	}

	$effect(() => {
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		if (dialogWorkspaceID !== workspaceID) {
			dialogWorkspaceID = workspaceID;
			pendingTimeRow = null;
			removeTimeDialogOpen = false;
			replaceConfirmOpen = false;
		}
		if (workspaceID && loadedScheduleWorkspaceID !== workspaceID) void loadSchedules(workspaceID);
	});

	$effect(() => {
		const minutes = workspaceCtx.settings.slot_interval_minutes;
		// Leave the field alone while it says the same thing another way, such as "1h".
		if (untrack(() => parseDurationInput(intervalInput)) !== minutes)
			intervalInput = String(minutes);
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
<fieldset disabled={!isAdmin} class="@container m-0 min-w-0 space-y-10 border-0 p-0">
	<section id="posting-schedule" class="@container/schedule scroll-mt-24">
		<SectionHeader
			title={m.settings_weekly_times()}
			description={m.settings_new_rows_timezone({
				timezone: getTimezoneLabel(workspaceCtx.settings.timezone, getLocaleTag())
			})}
			class="mb-4"
		>
			{#snippet actions()}
				<Button
					onclick={() => (showSuggestSchedule = !showSuggestSchedule)}
					aria-expanded={showSuggestSchedule}
					variant="ghost"
					multiline
					size="sm"
				>
					<ThemeIcon role="sparkles" class="size-4" />
					{m.settings_suggest_pattern()}
				</Button>
			{/snippet}
		</SectionHeader>

		<div class="mb-5 space-y-2">
			<div class="flex flex-wrap items-end gap-3">
				<div
					class="@container grid w-full gap-2 @min-[40rem]/schedule:w-auto @min-[40rem]/schedule:flex-1"
				>
					<span id="new-time-days" class="text-sm font-medium">{m.settings_active_days()}</span>
					<div
						role="group"
						aria-labelledby="new-time-days"
						aria-describedby="new-time-error"
						class="grid grid-cols-4 gap-1 @min-[21rem]:grid-cols-7"
					>
						{#each dayOrder as dayIndex (dayIndex)}
							<Button
								variant="ghost"
								class="min-w-0 border-border px-0 text-muted-foreground aria-pressed:border-navigation-active aria-pressed:bg-navigation-active aria-pressed:font-semibold aria-pressed:text-navigation-active-foreground"
								aria-pressed={newTimeDays.includes(dayIndex)}
								aria-label={localizedWeekday(dayIndex, 'long')}
								onclick={() => toggleNewDay(dayIndex)}
							>
								{localizedWeekday(dayIndex)}
							</Button>
						{/each}
					</div>
				</div>
				<div
					class="grid flex-auto gap-2 @min-[40rem]/schedule:w-36 @min-[40rem]/schedule:flex-none"
				>
					<label class="text-sm font-medium" for="new-time">{m.settings_add_time_row()}</label>
					<Input
						id="new-time"
						bind:value={newTimeInput}
						type="time"
						step="900"
						aria-describedby="new-time-error"
					/>
				</div>
				<AsyncActionButton
					variant="outline"
					onclick={addTimeRow}
					icon="add"
					label={m.settings_add_time()}
				/>
			</div>
			<FieldFeedback id="new-time-error" error={newTimeError} touched={true} />
		</div>

		{#if showSuggestSchedule}
			<div class="mb-5 border-y py-4">
				<div class="flex flex-wrap items-end justify-between gap-3">
					<div class="space-y-2">
						<label class="text-sm font-medium" for="posts-per-day"
							>{m.settings_suggested_posts_day()}</label
						>
						{#if newTimeDays.length}
							<p class="text-xs text-muted-foreground">
								{m.settings_suggest_uses_days({
									days: dayOrder
										.filter((day) => newTimeDays.includes(day))
										.map((day) => localizedWeekday(day))
										.join(', ')
								})}
							</p>
						{/if}
						<Select.Root
							type="single"
							value={String(suggestedPostsPerDay)}
							onValueChange={(v: string) => (suggestedPostsPerDay = Number(v))}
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
					<div class="flex flex-wrap gap-2">
						<Button onclick={() => (showSuggestSchedule = false)} variant="outline" size="sm"
							>{m.common_cancel()}</Button
						>
						<AsyncActionButton
							label={m.common_generate()}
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
				description={m.settings_queue_default_times()}
				variant="muted"
				size="sm"
				headingLevel={3}
			/>
		{:else if scheduleDataReady}
			<div class="divide-y">
				<div
					class="hidden grid-cols-[8rem_1fr_3rem] items-center py-2 text-xs font-medium text-muted-foreground @min-[34rem]/schedule:grid"
				>
					<span>{m.batch_time()}</span>
					<div class="grid grid-cols-7 text-center">
						{#each dayOrder as dayIndex (dayIndex)}
							<span>{localizedWeekday(dayIndex)}</span>
						{/each}
					</div>
				</div>
				{#each scheduleRows as row (row.key)}
					{@const time = formatTime(row.local_hour, row.local_minute)}
					<div
						class="grid grid-cols-[1fr_3rem] items-center py-1 @min-[34rem]/schedule:grid-cols-[8rem_1fr_3rem]"
					>
						<div class="min-w-0 text-sm">
							<div class="font-medium tabular-nums">{time}</div>
							{#if row.label}
								<div class="text-xs wrap-anywhere text-muted-foreground">{row.label}</div>
							{/if}
						</div>
						<div
							role="group"
							aria-label={time}
							class="col-span-full row-start-2 grid grid-cols-4 pb-2 @min-[21rem]/schedule:grid-cols-7 @min-[34rem]/schedule:col-span-1 @min-[34rem]/schedule:row-auto @min-[34rem]/schedule:pb-0"
						>
							{#each dayOrder as dayIndex (dayIndex)}
								<label
									class="flex min-h-11 flex-col items-center justify-center gap-1 text-xs text-muted-foreground has-enabled:cursor-pointer"
								>
									<span class="@min-[34rem]/schedule:hidden">{localizedWeekday(dayIndex)}</span>
									<Checkbox
										bind:checked={
											() => pendingCells.get(cellKey(row, dayIndex)) ?? Boolean(row.days[dayIndex]),
											() => void toggleScheduleCell(row, dayIndex)
										}
										aria-label={m.settings_toggle_schedule_cell({
											day: localizedWeekday(dayIndex, 'long'),
											time
										})}
									/>
								</label>
							{/each}
						</div>
						<Button
							variant="ghost"
							size="icon-sm"
							class="col-start-2 row-start-1 justify-self-center text-muted-foreground @min-[34rem]/schedule:col-start-3"
							onclick={() => requestRemoveTimeRow(row)}
							aria-label={m.settings_remove_time_row({ time })}
						>
							<ThemeIcon role="delete" class="size-4" />
						</Button>
					</div>
				{/each}
			</div>
		{/if}
	</section>

	<SettingGroup>
		<SettingRow for="random-delay" label={m.settings_time_variation()}>
			<Select.Root
				type="single"
				value={String(workspaceCtx.settings.random_delay_minutes)}
				onValueChange={(v: string) => {
					edit({ random_delay_minutes: Number(v) });
				}}
			>
				<Select.Trigger id="random-delay" class="w-full">
					{delayLabel(workspaceCtx.settings.random_delay_minutes)}
				</Select.Trigger>
				<Select.Content>
					{#each [0, 5, 10, 15, 30, 45, 60] as delay (delay)}
						<Select.Item value={String(delay)}>{delayLabel(delay)}</Select.Item>
					{/each}
				</Select.Content>
			</Select.Root>
		</SettingRow>
	</SettingGroup>

	<SettingGroup id="time-picker-range" title={m.settings_time_picker_range()}>
		{#each hourFields as { key, id, label } (key)}
			<SettingRow for={id} {label}>
				<Select.Root
					value={String(workspaceCtx.settings[key])}
					onValueChange={(v: string) => {
						edit({ [key]: Number(v) });
					}}
				>
					<Select.Trigger
						{id}
						class="w-full"
						aria-invalid={timeRangeInvalid}
						aria-describedby="time-range-error"
					>
						{formatClockHour(workspaceCtx.settings[key])}
					</Select.Trigger>
					<Select.Content class="max-h-60 overflow-y-auto">
						{#each Array.from({ length: 24 }, (_, i) => i) as hour (hour)}
							<Select.Item value={String(hour)}>{formatClockHour(hour)}</Select.Item>
						{/each}
					</Select.Content>
				</Select.Root>
			</SettingRow>
		{/each}
		<SettingRow for="interval" label={m.settings_interval()} error={intervalError}>
			<Input
				id="interval"
				type="text"
				value={intervalInput}
				oninput={(e) => handleIntervalChange((e.target as HTMLInputElement).value)}
				placeholder={m.settings_interval_placeholder()}
				aria-invalid={Boolean(intervalError)}
				aria-describedby="interval-error"
			/>
		</SettingRow>
	</SettingGroup>
	<FieldFeedback
		id="time-range-error"
		error={timeRangeInvalid ? m.settings_time_range_invalid() : ''}
		touched={true}
	/>
</fieldset>

<DestructiveConfirmDialog
	bind:open={replaceConfirmOpen}
	mark="stop"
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
