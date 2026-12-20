<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { CalendarDate, type DateValue } from '@internationalized/date';
	import { Button } from '@openpost/ui/components/button';
	import { Calendar, Day } from '@openpost/ui/components/calendar';
	import { Label } from '@openpost/ui/components/label';
	import { createQuery } from '@tanstack/svelte-query';
	import { schedulingPublicationsQueryOptions } from '@openpost/query-catalog';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { createDelayedVisibility } from '#lib/query/presentation.svelte.ts';
	import { publicationCalendarOccurrence } from '#lib/publication-calendar.ts';
	import { mediaUsageStatusLabel } from '#lib/media-presentation.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { formatClockTime, formatWallClockTime } from '#lib/relative-time.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import Disclosure from '#lib/components/disclosure.svelte';
	import { Input } from '@openpost/ui/components/input';
	import * as Select from '@openpost/ui/components/select';
	import * as Popover from '@openpost/ui/components/popover';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { parseNaturalScheduleInput } from './compose/schedule-language';
	import {
		workspaceClock,
		workspaceScheduleToISO,
		workspaceDateKeyFromISO
	} from './compose/schedule-timezone';

	interface Props {
		open?: boolean;
		selectedDate?: CalendarDate;
		selectedTime?: string | null;
		workspaceId: string;
		timeSlots: string[];
		timezone: string;
		weekStartsOn: 0 | 1 | 2 | 3 | 4 | 5 | 6;
		externalError?: string;
		suggesting?: boolean;
		submitting?: boolean;
		canSchedule?: boolean;
		/** Why scheduling is unavailable; shown only while `canSchedule` is false. */
		blockedReason?: string;
		randomDelayOverride?: string;
		randomDelayOptions?: number[];
		defaultRandomDelayMinutes?: number;
		onSuggest: () => void | Promise<void>;
		/** Label of the confirm button; defaults to "Schedule". */
		submitLabel?: string;
		onSchedule: () => void | Promise<void>;
		onClear?: () => void;
	}

	let {
		open = $bindable(false),
		selectedDate = $bindable<CalendarDate | undefined>(undefined),
		selectedTime = $bindable<string | null>(null),
		workspaceId,
		timeSlots,
		timezone,
		weekStartsOn,
		externalError = '',
		suggesting = false,
		submitting = false,
		canSchedule = true,
		blockedReason = '',
		randomDelayOverride = $bindable('default'),
		randomDelayOptions = [],
		defaultRandomDelayMinutes = 0,
		onSuggest,
		submitLabel,
		onSchedule,
		onClear
	}: Props = $props();

	const quickOptionClass = 'min-h-11 border-border py-1 text-balance wrap-anywhere sm:min-h-8';
	let scheduleInput = $state('');
	let inputError = $state('');
	const parsedPreview = $derived.by(() => {
		if (!scheduleInput.trim()) return '';
		const requested = parseNaturalScheduleInput(scheduleInput, new Date(), timezone);
		if (!requested) return '';
		const at = workspaceScheduleToISO(requested.date, requested.time, timezone);
		return at
			? new Date(at).toLocaleString(getLocaleTag(), {
					weekday: 'short',
					day: 'numeric',
					month: 'short',
					hour: 'numeric',
					minute: '2-digit',
					timeZone: timezone
				})
			: '';
	});
	let timeSlotsOpen = $state(false);
	let browsedDate = $state<CalendarDate>();
	let visibleMonth = $state<DateValue>();
	const isPastDay = $derived(
		Boolean(browsedDate && browsedDate.compare(workspaceClock(timezone).date) < 0)
	);
	// The confirm button stays disabled until a time is chosen; say why next to the field.
	const needsDateTime = $derived(!scheduleInput.trim() && (!selectedDate || !selectedTime));
	const agendaDate = $derived(browsedDate ?? workspaceClock(timezone).date);
	const agendaDateLabel = $derived(
		agendaDate.toDate(timezone).toLocaleDateString(getLocaleTag(), {
			weekday: 'long',
			month: 'short',
			day: 'numeric',
			timeZone: timezone
		})
	);
	const calendarRange = $derived.by(() => {
		const month = visibleMonth ?? workspaceClock(timezone).date;
		const start = new CalendarDate(month.year, month.month, 1);
		return {
			calendarFrom: workspaceScheduleToISO(start.subtract({ days: 6 }), '00:00', timezone) ?? '',
			calendarBefore:
				workspaceScheduleToISO(start.add({ months: 1, days: 7 }), '00:00', timezone) ?? '',
			limit: 100,
			allPages: true
		};
	});
	const postsQuery = createQuery(() => ({
		...schedulingPublicationsQueryOptions(schedulingQueryAPI, workspaceId, calendarRange),
		enabled:
			open && Boolean(workspaceId && calendarRange.calendarFrom && calendarRange.calendarBefore)
	}));
	const showLoading = createDelayedVisibility(() => open && postsQuery.isPending);
	const entries = $derived.by(() =>
		(postsQuery.data ?? [])
			.flatMap((post) => {
				const occursAt = publicationCalendarOccurrence(post);
				if (post.workspace_id !== workspaceId || !occursAt) return [];
				return [{ post, occursAt, date: workspaceDateKeyFromISO(occursAt, timezone) }];
			})
			.sort((a, b) => a.occursAt.localeCompare(b.occursAt))
	);
	const dayEntries = $derived(entries.filter((entry) => entry.date === agendaDate.toString()));
	function postCountLabel(count: number) {
		return count === 1
			? m.activity_thread_post_one({ count })
			: m.calendar_day_posts_summary({ count });
	}

	const postsPerDay = $derived.by(() => {
		const counts = new Map<string, number>();
		for (const entry of entries) {
			if (entry.date) counts.set(entry.date, (counts.get(entry.date) ?? 0) + 1);
		}
		return counts;
	});

	$effect(() => {
		if (!open || isPastDay) timeSlotsOpen = false;
	});

	$effect(() => {
		if (!open) return;
		const date = selectedDate ?? workspaceClock(timezone).date;
		browsedDate = date;
		visibleMonth = date;
	});

	function browseDate(date: DateValue | undefined) {
		if (!date) return;
		browsedDate = new CalendarDate(date.year, date.month, date.day);
		if (date.compare(workspaceClock(timezone).date) >= 0) selectedDate = browsedDate;
		scheduleInput = '';
		inputError = '';
	}

	function formatPostTime(occursAt: string) {
		return formatClockTime(occursAt, timezone);
	}
	const effectiveRandomDelayMinutes = $derived.by(() => {
		if (randomDelayOverride === 'default') return defaultRandomDelayMinutes;
		const value = Number(randomDelayOverride);
		return Number.isFinite(value) ? Math.max(0, Math.round(value)) : defaultRandomDelayMinutes;
	});

	function formatRandomDelay(minutes: number): string {
		if (!Number.isFinite(minutes) || minutes <= 0) return m.compose_exact_time();
		if (minutes === 1) return m.compose_random_delay_one_minute();
		if (minutes === 60) return m.compose_random_delay_one_hour();
		return m.compose_random_delay_minutes({ minutes });
	}

	function applyScheduleInput(): boolean {
		const trimmed = scheduleInput.trim();
		if (!trimmed) {
			inputError = '';
			return true;
		}
		const parsed = parseNaturalScheduleInput(trimmed, new Date(), timezone);
		if (!parsed) {
			inputError = m.compose_parse_time_failed();
			return false;
		}
		if (!workspaceScheduleToISO(parsed.date, parsed.time, timezone)) {
			inputError = m.compose_invalid_timezone_time();
			return false;
		}
		selectedDate = parsed.date;
		selectedTime = parsed.time;
		scheduleInput = '';
		inputError = '';
		return true;
	}

	function clearSchedule() {
		selectedDate = undefined;
		selectedTime = null;
		scheduleInput = '';
		inputError = '';
		browsedDate = undefined;
		onClear?.();
	}

	function selectTime(time: string) {
		if (isPastDay) return;
		if (!selectedDate) {
			const today = workspaceClock(timezone).date;
			selectedDate = new CalendarDate(today.year, today.month, today.day);
		}
		selectedTime = time;
		timeSlotsOpen = false;
		scheduleInput = '';
		inputError = '';
	}

	async function selectNextSlot() {
		const previousDate = selectedDate;
		const previousInput = scheduleInput;
		await onSuggest();
		if (selectedDate !== previousDate && scheduleInput === previousInput) {
			scheduleInput = '';
			inputError = '';
		}
	}

	function selectTomorrow() {
		const tomorrow = workspaceClock(timezone).date.add({ days: 1 });
		selectedDate = new CalendarDate(tomorrow.year, tomorrow.month, tomorrow.day);
		selectedTime = '09:00';
		scheduleInput = '';
		inputError = '';
	}

	function selectInThreeHours() {
		const parsed = parseNaturalScheduleInput('in 3 hours', new Date(), timezone);
		if (!parsed) return;
		selectedDate = parsed.date;
		selectedTime = parsed.time;
		scheduleInput = '';
		inputError = '';
	}

	function close() {
		inputError = '';
		open = false;
	}

	async function schedule() {
		if (!applyScheduleInput() || !selectedDate || !selectedTime) return;
		const scheduledAt = workspaceScheduleToISO(selectedDate, selectedTime, timezone);
		if (!scheduledAt) {
			inputError = m.compose_invalid_timezone_time();
			return;
		}
		if (new Date(scheduledAt).getTime() <= Date.now()) {
			inputError = m.compose_schedule_future();
			return;
		}
		open = false;
		await onSchedule();
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		data-testid="schedule-dialog-shell"
		mobileLayout="fullscreen"
		class="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-[44rem]"
	>
		<Dialog.Header
			class="min-h-15 shrink-0 flex-row flex-wrap items-baseline gap-x-3 border-b ps-4 pe-14 pt-[max(1rem,env(safe-area-inset-top))] pb-3 text-start sm:ps-5"
		>
			<Dialog.Title>{m.compose_schedule()}</Dialog.Title>
			<Dialog.Description class="text-sm wrap-anywhere text-muted-foreground">
				{m.compose_schedule_timezone({ timezone })}
			</Dialog.Description>
		</Dialog.Header>

		<div
			data-testid="schedule-dialog-body"
			class="schedule-body min-h-0 flex-1 space-y-3 overflow-y-auto py-3 sm:space-y-4 sm:p-5"
		>
			{#if !canSchedule && blockedReason}
				<InlineNotice tone="warning" message={blockedReason} class="mx-3 sm:mx-0" />
			{/if}
			<form
				class="mx-3 space-y-2 sm:mx-0"
				onsubmit={(event) => {
					event.preventDefault();
					applyScheduleInput();
				}}
			>
				<Input
					bind:value={scheduleInput}
					placeholder={m.compose_schedule_input_placeholder()}
					class="min-h-11 text-base sm:min-h-9 sm:text-sm pointer-coarse:min-h-11"
					aria-label={m.compose_schedule_time()}
				/>
				{#if inputError || externalError}
					<p role="alert" class="px-1 text-xs text-destructive">
						{inputError || externalError}
					</p>
				{:else if parsedPreview}
					<p class="px-1 text-sm font-medium text-primary" aria-live="polite">
						{m.compose_schedule_selected_time({ schedule: parsedPreview })}
					</p>
				{/if}
			</form>

			<div
				aria-label={m.compose_quick_schedule()}
				role="group"
				class="mx-3 grid grid-cols-[3fr_2fr] gap-2 sm:mx-0 sm:flex sm:flex-wrap"
			>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					multiline
					class="{quickOptionClass} col-span-2 gap-2"
					onclick={selectNextSlot}
					disabled={suggesting}
				>
					{#if suggesting}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{:else}
						<ThemeIcon role="calendar" class="size-4" />
					{/if}
					{m.compose_next_free_slot()}
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					multiline
					class={quickOptionClass}
					onclick={selectTomorrow}
				>
					{m.compose_tomorrow_time({ time: formatWallClockTime('09:00') })}
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					multiline
					class={quickOptionClass}
					onclick={selectInThreeHours}
				>
					{m.compose_in_three_hours()}
				</Button>
			</div>

			<div class="grid gap-3 sm:grid-cols-[19.25rem_minmax(0,1fr)] sm:gap-5">
				<div class="date-picker mx-auto w-full max-w-sm min-w-0 px-1 min-[21rem]:px-3 sm:px-0">
					<Calendar
						type="single"
						value={browsedDate}
						onValueChange={browseDate}
						bind:placeholder={visibleMonth}
						numberOfMonths={1}
						pagedNavigation
						preventDeselect
						locale={getLocaleTag()}
						class="w-full bg-transparent p-0 [--cell-size:2.75rem]"
						{weekStartsOn}
					>
						{#snippet day({ day })}
							{@const count = postsPerDay.get(day.toString()) ?? 0}
							<Tip label={count ? postCountLabel(count) : ''}>
								{#snippet trigger(tipProps)}
									<Day
										{...tipProps}
										class="relative w-full focus-visible:ring-2 focus-visible:outline-none"
									>
										{day.day}
										{#if count > 0}<span
												aria-hidden="true"
												class="absolute bottom-1 size-1 rounded-full bg-current"
											></span>{/if}
									</Day>
								{/snippet}
							</Tip>
						{/snippet}
					</Calendar>
				</div>
				<section
					data-testid="schedule-dialog-agenda"
					aria-label={agendaDateLabel}
					class="contents sm:block sm:min-w-0 sm:border-s sm:ps-5"
				>
					<div class="mx-3 min-w-0 max-sm:order-first max-sm:border-t max-sm:pt-3 sm:mx-0 sm:pt-2">
						<h2 class="text-sm font-medium">{agendaDateLabel}</h2>
						{#if isPastDay}
							<p class="mt-2 text-sm text-muted-foreground">{m.compose_schedule_future()}</p>
						{:else}
							<div class="space-y-1 sm:mt-2 sm:space-y-2">
								<div class="flex items-center justify-between gap-2">
									<Label for="composer-schedule-time">{m.compose_schedule_publish_time()}</Label>
									<Popover.Root bind:open={timeSlotsOpen}>
										<Popover.Trigger>
											{#snippet child({ props })}
												<Button {...props} variant="ghost" size="xs" class="gap-1.5">
													{m.compose_schedule_saved_slots()}
													<ThemeIcon role="chevron-down" class="size-3" />
												</Button>
											{/snippet}
										</Popover.Trigger>
										<Popover.Content align="end" class="w-72 p-2">
											<div data-testid="schedule-dialog-time-list" class="max-h-60 overflow-y-auto">
												{#if timeSlots.length === 0}
													<p class="p-3 text-sm text-muted-foreground">
														{m.compose_no_remaining_slots_today()}
													</p>
												{:else}
													<div class="grid grid-cols-3 gap-1">
														{#each timeSlots as time (time)}
															<Button
																type="button"
																variant={selectedTime === time ? 'default' : 'ghost'}
																size="sm"
																onclick={() => selectTime(time)}
																aria-pressed={selectedTime === time}
																class="tabular-nums">{time}</Button
															>
														{/each}
													</div>
												{/if}
											</div>
										</Popover.Content>
									</Popover.Root>
								</div>
								<div class="flex items-center gap-2">
									<Input
										id="composer-schedule-time"
										type="time"
										step="60"
										value={selectedTime ?? ''}
										oninput={(event) => selectTime(event.currentTarget.value)}
										aria-describedby={needsDateTime ? 'composer-schedule-time-hint' : undefined}
										class="min-h-11 min-w-0 text-base tabular-nums sm:min-h-9 sm:text-sm pointer-coarse:min-h-11"
									/>
									{#if selectedDate || selectedTime}
										<Button
											type="button"
											variant="ghost"
											size="icon"
											aria-label={m.compose_clear_schedule()}
											onclick={clearSchedule}><ThemeIcon role="close" class="size-4" /></Button
										>
									{/if}
								</div>
								{#if needsDateTime}
									<p id="composer-schedule-time-hint" class="text-xs text-muted-foreground">
										{m.compose_select_date_time()}
									</p>
								{/if}
							</div>
						{/if}
					</div>
					<div class="mx-3 min-h-0 border-t pt-3 sm:mx-0 sm:mt-4">
						{#if dayEntries.length}
							<h3 class="mb-1 text-sm font-medium">{postCountLabel(dayEntries.length)}</h3>
						{/if}
						{#if postsQuery.isError}
							<InlineNotice tone="error" message={m.calendar_failed_load()} />
							<Button variant="ghost" size="sm" onclick={() => postsQuery.refetch()}
								>{m.common_retry()}</Button
							>
						{/if}
						{#if showLoading.current}
							<PageLoading layout="list" items={2} label={m.common_loading()} defer={false} />
						{:else if postsQuery.data && dayEntries.length === 0}
							<p class="text-sm text-muted-foreground">{m.compose_schedule_empty_day()}</p>
						{:else}
							<ul class="max-h-56 divide-y overflow-y-auto">
								{#each dayEntries as { post, occursAt } (post.id)}
									<li class="grid grid-cols-[3rem_minmax(0,1fr)] gap-3 py-3">
										<time
											datetime={occursAt}
											class="pt-0.5 text-xs font-medium text-muted-foreground tabular-nums"
											>{formatPostTime(occursAt)}</time
										>
										<div class="min-w-0">
											<p class="line-clamp-2 text-sm font-medium wrap-anywhere">
												{post.title || post.source_text || m.common_untitled_post()}
											</p>
											<p class="mt-1 text-xs text-muted-foreground">
												{mediaUsageStatusLabel(post.status)}
											</p>
											{#if post.title && post.source_text && post.source_text !== post.title}<p
													class="mt-1 line-clamp-2 text-xs wrap-anywhere text-muted-foreground"
												>
													{post.source_text}
												</p>{/if}
										</div>
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				</section>
			</div>

			{#if randomDelayOptions.length > 0}
				<Disclosure summary={m.compose_randomize_time()} class="mx-3 border-t sm:mx-0">
					{#snippet summaryEnd()}
						<span class="text-xs font-normal text-muted-foreground"
							>{formatRandomDelay(effectiveRandomDelayMinutes)}</span
						>
					{/snippet}
					<div class="pb-2">
						<div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
							<Select.Root
								type="single"
								value={randomDelayOverride}
								onValueChange={(value) => (randomDelayOverride = value || 'default')}
							>
								<Select.Trigger
									class="w-full shrink-0 sm:w-64"
									aria-label={m.compose_randomize_time()}
								>
									{randomDelayOverride === 'default'
										? m.compose_workspace_default({
												delay: formatRandomDelay(defaultRandomDelayMinutes)
											})
										: formatRandomDelay(effectiveRandomDelayMinutes)}
								</Select.Trigger>
								<Select.Content>
									<Select.Item value="default">
										{m.compose_workspace_default({
											delay: formatRandomDelay(defaultRandomDelayMinutes)
										})}
									</Select.Item>
									{#each randomDelayOptions as minutes (minutes)}
										<Select.Item value={String(minutes)}>{formatRandomDelay(minutes)}</Select.Item>
									{/each}
								</Select.Content>
							</Select.Root>
						</div>
					</div>
				</Disclosure>
			{/if}
		</div>

		<Dialog.Footer
			class="shrink-0 flex-row justify-end border-t px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 sm:py-4"
		>
			<Button type="button" variant="ghost" onclick={close}>{m.common_cancel()}</Button>
			<Button
				type="button"
				onclick={schedule}
				class="max-sm:flex-1"
				disabled={submitting ||
					suggesting ||
					!canSchedule ||
					(!scheduleInput.trim() && (isPastDay || !selectedDate || !selectedTime))}
			>
				{#if submitting}<ProtectedIcon
						icon="loading"
						class="me-2 size-4 animate-spin motion-reduce:animate-none"
					/>{/if}
				{submitLabel ?? m.compose_schedule()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

<style>
	.schedule-body {
		--schedule-surface: var(--background);
		--schedule-shadow: color-mix(in oklch, var(--foreground) 14%, transparent);
		/* The local layer covers the shadow when the last row comes into view. */
		background:
			linear-gradient(transparent, var(--schedule-surface) 50%) bottom / 100% 2rem no-repeat local,
			linear-gradient(transparent, var(--schedule-shadow)) bottom / 100% 1rem no-repeat scroll;
	}

	:global([data-theme-id='dither-orange']) .schedule-body {
		--schedule-surface: var(--card);
	}

	.date-picker :global([role='gridcell']),
	.date-picker :global([data-calendar-head-cell]) {
		width: calc(100% / 7);
	}
	.date-picker :global([role='gridcell']),
	.date-picker :global([data-bits-day]) {
		height: 2.75rem;
	}

	.date-picker :global([data-calendar-grid-row]) {
		margin-top: 0;
	}
</style>
