<script lang="ts">
	import { untrack } from 'svelte';
	import { CalendarDate, type DateValue } from '@internationalized/date';
	import { createInfiniteQuery, createQuery } from '@tanstack/svelte-query';
	import {
		analyticsOverviewQueryOptions,
		nextPostingSlotQueryOptions,
		schedulingPublicationsQueryOptions
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Calendar, Day } from '@openpost/ui/components/calendar';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import * as Popover from '@openpost/ui/components/popover';
	import * as Select from '@openpost/ui/components/select';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { createFreeTimes } from '#lib/calendar/free-times.svelte.ts';
	import { dayOfWeek } from '#lib/calendar/calendar-days.ts';
	import { goodTimes } from '#lib/calendar/plan-week.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { analyticsQueryAPI } from '#lib/query/analytics.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import {
		publicationCalendarOccurrence,
		publicationTentativeOccurrence
	} from '#lib/publication-calendar.ts';
	import { formatClockTime, formatWallClockTime } from '#lib/relative-time.ts';
	import { parseNaturalScheduleInput } from './compose/schedule-language';
	import { nextSlotChoice, type ScheduleChoice } from './compose/schedule-slots';
	import {
		isSchedulableInstant,
		workspaceClock,
		workspaceDateKeyFromISO,
		workspaceScheduleToISO
	} from './compose/schedule-timezone';

	type ScheduleOutcome = string | void | Promise<string | void>;

	interface Props {
		open?: boolean;
		selectedDate?: CalendarDate;
		selectedTime?: string | null;
		workspaceId: string;
		/** The post's words, when the page behind does not show which post this is. */
		subject?: string;
		/** The post is in the queue, so clearing takes it out. Otherwise only a date goes. */
		scheduled?: boolean;
		/** The post being scheduled; the day shows it as "This post" instead of as a second entry. */
		publicationId?: string;
		/** Every time of the workspace's time picker that is still possible on a date. */
		pickerTimes: (date: CalendarDate) => string[];
		timezone: string;
		weekStartsOn: 0 | 1 | 2 | 3 | 4 | 5 | 6;
		submitting?: boolean;
		/**
		 * `schedule` queues the post. `plan` keeps a draft with a planned date, because
		 * something else is still missing. `blocked` allows neither.
		 */
		mode?: 'schedule' | 'plan' | 'blocked';
		/** Why the post is not scheduled yet; shown for `plan` and `blocked`. */
		note?: string;
		/** Opens account connection when that is what is missing. */
		onConnect?: () => void;
		/** Leads to the field that fixes what the note names. */
		onFix?: () => void;
		randomDelayOverride?: string;
		randomDelayOptions?: number[];
		defaultRandomDelayMinutes?: number;
		/** Label of the confirm button; defaults to "Schedule". */
		submitLabel?: string;
		/**
		 * The dialog stays open until this settles. Resolve with a message when it did not
		 * happen; the dialog shows it and puts the bound values back.
		 */
		onSchedule: () => ScheduleOutcome;
		/** Keeps the date on the draft without queueing it. */
		onPlan?: () => ScheduleOutcome;
		/** The bound values are back to what they were, because the choice was not kept. */
		onFailed?: () => void;
		/** Runs after the date is gone, with what it was. */
		onClear?: (was: { date?: CalendarDate; time: string | null }) => void | Promise<void>;
	}

	let {
		open = $bindable(false),
		selectedDate = $bindable<CalendarDate | undefined>(undefined),
		selectedTime = $bindable<string | null>(null),
		workspaceId,
		publicationId = '',
		subject = '',
		scheduled = false,
		pickerTimes,
		timezone,
		weekStartsOn,
		submitting = false,
		mode = 'schedule',
		note = '',
		onConnect,
		onFix,
		randomDelayOverride = $bindable('default'),
		randomDelayOptions = [],
		defaultRandomDelayMinutes = 0,
		submitLabel,
		onSchedule,
		onPlan,
		onFailed,
		onClear
	}: Props = $props();

	const calendarDate = (value: DateValue) => new CalendarDate(value.year, value.month, value.day);

	// Nothing leaves this dialog until it is confirmed, so Escape and Cancel really cancel.
	let picked = $state.raw<{ date?: CalendarDate; time?: string }>(
		untrack(() => ({ date: selectedDate, time: selectedTime ?? undefined }))
	);
	let delayOverride = $state(untrack(() => randomDelayOverride));
	const hadSchedule = untrack(() => Boolean(selectedDate && onClear));
	let text = $state('');
	let submitError = $state('');
	let slotRequest = $state<symbol>();
	const findingSlot = $derived(Boolean(slotRequest));
	let confirming = $state(false);
	const busy = $derived(submitting || confirming);
	let pickerOpen = $state(false);
	let content = $state<HTMLElement | null>(null);
	let leaving: (() => void) | undefined;
	let visibleMonth = $state<DateValue>(
		untrack(() => {
			const today = workspaceClock(timezone).date;
			return selectedDate && selectedDate.compare(today) > 0 ? selectedDate : today;
		})
	);

	let now = $state(Date.now());
	$effect(() => {
		if (!open) return;
		const timer = setInterval(() => (now = Date.now()), 15_000);
		return () => {
			clearInterval(timer);
			slotRequest = undefined;
		};
	});
	const today = $derived(workspaceClock(timezone, new Date(now)).date);
	const delayMinutes = $derived(
		delayOverride === 'default' ? defaultRandomDelayMinutes : Number(delayOverride)
	);

	const range = $derived.by(() => {
		const start = new CalendarDate(visibleMonth.year, visibleMonth.month, 1);
		return {
			calendarFrom: workspaceScheduleToISO(start.subtract({ days: 6 }), '00:00', timezone) ?? '',
			calendarBefore:
				workspaceScheduleToISO(start.add({ months: 1, days: 7 }), '00:00', timezone) ?? '',
			limit: 100,
			allPages: true
		};
	});
	const postsQuery = createQuery(() => ({
		...schedulingPublicationsQueryOptions(schedulingQueryAPI, workspaceId, range),
		enabled: open && Boolean(workspaceId && range.calendarFrom && range.calendarBefore)
	}));
	const freeTimes = createFreeTimes(
		() => {
			const start = new CalendarDate(visibleMonth.year, visibleMonth.month, 1);
			return {
				workspaceId,
				from: start.subtract({ days: 6 }).toString(),
				to: start.add({ months: 1, days: 7 }).toString(),
				publicationId,
				randomDelayMinutes: delayMinutes,
				enabled: open
			};
		},
		() => now
	);
	const nextSlotQuery = createQuery(() => ({
		...nextPostingSlotQueryOptions(schedulingQueryAPI, workspaceId),
		enabled: open && Boolean(workspaceId)
	}));
	const resultsQuery = createInfiniteQuery(() => ({
		...analyticsOverviewQueryOptions(analyticsQueryAPI, workspaceId, {
			days: 90,
			sort: 'visibility',
			limit: 1
		}),
		enabled: open && Boolean(workspaceId)
	}));
	const nextSlot = $derived(nextSlotChoice(nextSlotQuery.data, timezone, now));

	const posts = $derived(
		(postsQuery.data ?? [])
			.flatMap((post) => {
				const planned = publicationTentativeOccurrence(post);
				const at = planned ?? publicationCalendarOccurrence(post);
				if (!at || post.workspace_id !== workspaceId || post.id === publicationId) return [];
				return [
					{
						id: post.id,
						at,
						day: workspaceDateKeyFromISO(at, timezone),
						draft: Boolean(planned),
						title: post.title || post.source_text || m.common_untitled_post()
					}
				];
			})
			.sort((left, right) => Date.parse(left.at) - Date.parse(right.at))
	);

	function isNextSlotPhrase(value: string) {
		const phrase = value.trim().toLowerCase();
		return (
			/^next( (free|open))?( slot)?$/.test(phrase) ||
			phrase === m.compose_next_free_slot().toLowerCase()
		);
	}

	// Typed text resolves as it is typed. While it says nothing yet, nothing is chosen.
	const typed = $derived.by<Partial<ScheduleChoice> | undefined>(() => {
		if (!text.trim()) return undefined;
		if (isNextSlotPhrase(text)) return nextSlot ?? {};
		return parseNaturalScheduleInput(text, new Date(now), timezone) ?? {};
	});
	const choice = $derived(typed ?? picked);
	const unread = $derived(Boolean(typed && !typed.date && !isNextSlotPhrase(text)));
	const day = $derived(
		choice.date && choice.date.compare(today) >= 0 ? calendarDate(choice.date) : today
	);
	const instant = $derived(
		choice.date && choice.time
			? workspaceScheduleToISO(choice.date, choice.time, timezone)
			: undefined
	);
	const problem = $derived.by(() => {
		if (!choice.date || !choice.time) return '';
		if (!instant) return m.compose_invalid_timezone_time();
		if (isSchedulableInstant(instant, delayMinutes, now)) return '';
		return delayMinutes > 0
			? m.compose_schedule_too_soon_for_delay({ minutes: delayMinutes })
			: m.compose_schedule_future();
	});
	const canConfirm = $derived(
		Boolean(instant) && !problem && mode !== 'blocked' && !busy && !findingSlot
	);

	/** Times of the shown weekday that did well before. Nothing until there are results to go by. */
	const wentWell = $derived(
		goodTimes(resultsQuery.data?.pages[0]?.posting_times?.times ?? [], dayOfWeek(day))
	);
	/** Good times outside the posting schedule offered for one day. */
	const GOOD_TIMES = 2;
	const rows = $derived.by(() => {
		const key = day.toString();
		const items: {
			key: string;
			time: string;
			at: string;
			post?: (typeof posts)[number];
			chosen?: boolean;
			well?: boolean;
		}[] = posts
			.filter((post) => post.day === key)
			.map((post) => ({ key: post.id, time: '', at: post.at, post }));
		const taken = new Set(items.map(({ at }) => Date.parse(at)));
		const isOpen = (time: string) => {
			const at = Date.parse(workspaceScheduleToISO(day, time, timezone) ?? '');
			return at > now && !taken.has(at);
		};
		const free = freeTimes.on(key);
		const good = wentWell.filter((time) => !free.includes(time) && isOpen(time));
		const times = new Set([...free, ...good.slice(0, GOOD_TIMES)]);
		const chosen = choice.date && choice.date.compare(day) === 0 ? choice.time : undefined;
		if (chosen) times.add(chosen);
		for (const time of times) {
			const at = workspaceScheduleToISO(day, time, timezone);
			const well = wentWell.some((hour) => hour.slice(0, 2) === time.slice(0, 2));
			if (at) items.push({ key: time, time, at, chosen: time === chosen, well });
		}
		return items.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
	});

	const dots = $derived.by(() => {
		const days: Record<string, { count: number; marks: boolean[] }> = {};
		for (const post of posts) {
			if (!post.day) continue;
			const entry = (days[post.day] ??= { count: 0, marks: [] });
			entry.count++;
			if (entry.marks.length < 3) entry.marks.push(post.draft);
		}
		return days;
	});

	const formatDay = (date: CalendarDate, options: Intl.DateTimeFormatOptions) =>
		date.toDate('UTC').toLocaleDateString(getLocaleTag(), { ...options, timeZone: 'UTC' });
	const dayLabel = $derived(formatDay(day, { weekday: 'long', day: 'numeric', month: 'long' }));
	const readback = $derived.by(() => {
		if (!choice.date || !choice.time) return '';
		return m.compose_schedule_from_now({
			schedule: formatDay(choice.date, {
				weekday: 'long',
				day: 'numeric',
				month: 'long',
				year: choice.date.year === today.year ? undefined : 'numeric'
			}),
			time: formatWallClockTime(choice.time)
		});
	});
	const distance = $derived.by(() => {
		if (!instant) return '';
		const minutes = Math.max(1, Math.round((Date.parse(instant) - now) / 60_000));
		const relative = new Intl.RelativeTimeFormat(getLocaleTag());
		if (minutes < 60) return relative.format(minutes, 'minute');
		if (minutes < 24 * 60) return relative.format(Math.round(minutes / 60), 'hour');
		return relative.format(Math.floor(minutes / (24 * 60)), 'day');
	});

	function postCountLabel(count: number) {
		return count === 1
			? m.activity_thread_post_one({ count })
			: m.calendar_day_posts_summary({ count });
	}

	function formatRandomDelay(minutes: number): string {
		if (!Number.isFinite(minutes) || minutes <= 0) return m.compose_exact_time();
		if (minutes === 1) return m.compose_random_delay_one_minute();
		if (minutes === 60) return m.compose_random_delay_one_hour();
		return m.compose_random_delay_minutes({ minutes });
	}

	function pick(next: { date?: CalendarDate; time?: string }) {
		slotRequest = undefined;
		picked = next;
		text = '';
		submitError = '';
		if (next.date) visibleMonth = next.date;
	}

	function type(value: string) {
		slotRequest = undefined;
		text = value;
		submitError = '';
		// The calendar follows what the text says.
		if (typed?.date) visibleMonth = typed.date;
	}

	// A day alone is not a schedule, so it brings a time: the one already chosen when it
	// still fits, otherwise the first free slot.
	function pickDay(value: DateValue | undefined) {
		if (!value) return;
		const date = calendarDate(value);
		const fits = (time: string | undefined) => {
			const at = time && workspaceScheduleToISO(date, time, timezone);
			return Boolean(at && isSchedulableInstant(at, delayMinutes, now));
		};
		const time = [choice.time, freeTimes.on(date.toString())[0], '09:00'].find(fits);
		pick({ date, time });
	}

	const pickTime = (time: string) => pick({ date: day, time: time || undefined });

	async function pickNextSlot(): Promise<boolean> {
		if (!open || busy || findingSlot) return false;
		let found = nextSlot;
		if (!found) {
			// A pending Enter also submits. It belongs only to the choice that requested it.
			const request = Symbol();
			const workspace = workspaceId;
			const publication = publicationId;
			slotRequest = request;
			const result = await nextSlotQuery.refetch();
			if (slotRequest !== request) return false;
			slotRequest = undefined;
			if (!open || workspace !== workspaceId || publication !== publicationId) return false;
			found = nextSlotChoice(result.data, timezone);
			if (!found) {
				submitError = result.isError ? m.compose_next_free_slot_failed() : m.compose_no_free_slot();
				return false;
			}
		}
		pick(found);
		return true;
	}

	function pickTomorrow() {
		pick({ date: calendarDate(today.add({ days: 1 })), time: '09:00' });
	}

	function pickInThreeHours() {
		const parsed = parseNaturalScheduleInput('in 3 hours', new Date(), timezone);
		if (parsed) pick(parsed);
	}

	async function confirm() {
		if (!open || busy) return;
		if (isNextSlotPhrase(text) && !nextSlot && !(await pickNextSlot())) return;
		now = Date.now();
		if (unread) {
			submitError = m.compose_parse_time_failed();
			return;
		}
		if (!canConfirm || !choice.date || !choice.time) return;
		const before = { date: selectedDate, time: selectedTime, delay: randomDelayOverride };
		selectedDate = choice.date;
		selectedTime = choice.time;
		randomDelayOverride = delayOverride;
		submitError = '';
		confirming = true;
		try {
			submitError = (await (mode === 'plan' ? onPlan?.() : onSchedule())) || '';
		} finally {
			confirming = false;
		}
		if (!submitError) {
			open = false;
			return;
		}
		selectedDate = before.date;
		selectedTime = before.time;
		randomDelayOverride = before.delay;
		onFailed?.();
	}

	async function clear() {
		const was = { date: selectedDate, time: selectedTime };
		selectedDate = undefined;
		selectedTime = null;
		open = false;
		await onClear?.(was);
	}

	// On touch, opening straight into the keyboard would hide the calendar.
	function focusOnOpen(event: Event) {
		if (!window.matchMedia('(pointer: coarse)').matches) return;
		event.preventDefault();
		content?.focus();
	}
</script>

{#snippet quickOption(label: string, onclick: () => void, busy = false)}
	<Button
		type="button"
		variant="ghost"
		size="sm"
		class="shrink-0 border-border px-3 pointer-coarse:h-11"
		disabled={busy}
		{onclick}
	>
		{#if busy}
			<ProtectedIcon icon="loading" class="size-3.5 animate-spin motion-reduce:animate-none" />
		{/if}
		{label}
	</Button>
{/snippet}

<!-- Leaves to fix something and keeps the time chosen so far. -->
{#snippet leaveFor(label: string, action: () => void)}
	<button
		type="button"
		class="rounded-sm font-medium text-foreground underline underline-offset-4 pointer-coarse:py-2"
		onclick={() => {
			if (instant && !problem) {
				selectedDate = choice.date;
				selectedTime = choice.time ?? null;
			}
			leaving = action;
			open = false;
		}}
	>
		{label}
	</button>
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Content
		bind:ref={content}
		data-testid="schedule-dialog-shell"
		size="wide"
		mobileLayout="sheet"
		onOpenAutoFocus={focusOnOpen}
		onCloseAutoFocus={(event) => {
			if (!leaving) return;
			// The next place takes the focus, not the button that opened this.
			event.preventDefault();
			const action = leaving;
			leaving = undefined;
			action();
		}}
		class="flex flex-col gap-0 overflow-hidden p-0 text-sm max-sm:h-[min(47rem,calc(100dvh-0.75rem))]"
	>
		<Dialog.Header
			class="shrink-0 flex-row flex-wrap items-baseline gap-x-3 gap-y-0 ps-4 pe-14 pt-4 pb-3 text-start sm:ps-5"
		>
			<Dialog.Title>
				{mode === 'plan' ? m.calendar_plan_draft_title() : m.compose_schedule()}
			</Dialog.Title>
			<Dialog.Description class="text-sm wrap-anywhere text-muted-foreground">
				{m.compose_schedule_timezone({ timezone })}
			</Dialog.Description>
			{#if subject}
				<p dir="auto" class="mt-0.5 basis-full truncate text-ui-start text-sm">{subject}</p>
			{/if}
		</Dialog.Header>

		<div class="flex shrink-0 flex-col gap-2 pb-3 sm:flex-row sm:items-center sm:px-5 sm:pb-4">
			<div class="min-w-0 px-4 sm:flex-1 sm:px-0">
				<Input
					value={text}
					oninput={(event) => type(event.currentTarget.value)}
					placeholder={m.compose_schedule_input_placeholder()}
					aria-label={m.compose_schedule_time()}
					aria-describedby="schedule-readback"
					autocomplete="off"
					enterkeyhint="done"
					onkeydown={(event) => {
						if (event.key !== 'Enter' || event.isComposing || event.repeat) return;
						event.preventDefault();
						void confirm();
					}}
				/>
			</div>
			<div
				aria-label={m.compose_quick_schedule()}
				role="group"
				class="no-scrollbar flex gap-2 overflow-x-auto px-4 sm:shrink-0 sm:px-0"
			>
				{@render quickOption(m.compose_next_free_slot(), () => void pickNextSlot(), findingSlot)}
				{@render quickOption(
					m.compose_tomorrow_time({ time: formatWallClockTime('09:00') }),
					pickTomorrow
				)}
				{@render quickOption(m.compose_in_three_hours(), pickInThreeHours)}
			</div>
		</div>

		<div
			data-testid="schedule-dialog-body"
			class="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t sm:grid sm:grid-cols-[23rem_minmax(0,1fr)] sm:overflow-hidden"
		>
			<div class="date-picker px-3 pt-2 pb-3 sm:px-4">
				<Calendar
					type="single"
					value={choice.date}
					onValueChange={pickDay}
					bind:placeholder={visibleMonth}
					minValue={today}
					numberOfMonths={1}
					pagedNavigation
					preventDeselect
					fixedWeeks
					locale={getLocaleTag()}
					class="w-full bg-transparent p-0"
					{weekStartsOn}
				>
					{#snippet day({ day })}
						{@const planned = dots[day.toString()]}
						<Tip label={planned ? postCountLabel(planned.count) : ''}>
							{#snippet trigger(tipProps)}
								<Day
									{...tipProps}
									class="relative w-full focus-visible:ring-2 focus-visible:outline-none"
								>
									{day.day}
									{#if planned}
										<i aria-hidden="true" class="absolute bottom-1 flex gap-0.5">
											{#each planned.marks as draft, index (index)}
												<b
													class={[
														'size-1 rounded-full',
														draft ? 'ring-1 ring-current ring-inset' : 'bg-current'
													]}
												></b>
											{/each}
										</i>
									{/if}
								</Day>
							{/snippet}
						</Tip>
					{/snippet}
				</Calendar>
			</div>

			<section
				data-testid="schedule-dialog-agenda"
				aria-label={dayLabel}
				class="flex min-h-0 flex-col border-t px-4 pt-3 pb-2 sm:border-s sm:border-t-0 sm:px-5"
			>
				<div class="flex items-center justify-between gap-3">
					<h2 class="min-w-0 font-medium text-balance">{dayLabel}</h2>
					<div class="flex shrink-0 items-center gap-1">
						<Input
							type="time"
							step="60"
							value={choice.time ?? ''}
							onchange={(event) => pickTime(event.currentTarget.value)}
							aria-label={m.compose_schedule_publish_time()}
							class="w-auto tabular-nums"
						/>
						<Popover.Root bind:open={pickerOpen}>
							<Popover.Trigger>
								{#snippet child({ props })}
									<Button
										{...props}
										variant="ghost"
										size="icon"
										class="pointer-coarse:size-11"
										aria-label={m.compose_schedule_saved_slots()}
									>
										<ThemeIcon role="chevron-down" class="size-3.5" />
									</Button>
								{/snippet}
							</Popover.Trigger>
							<Popover.Content align="end" class="w-72 p-2">
								{@const times = pickerTimes(day)}
								<div data-testid="schedule-dialog-time-list" class="max-h-60 overflow-y-auto">
									{#if times.length === 0}
										<p class="p-3 text-sm text-muted-foreground">
											{m.compose_no_remaining_slots_today()}
										</p>
									{:else}
										<div class="grid grid-cols-3 gap-1">
											{#each times as time (time)}
												<Button
													type="button"
													variant={choice.time === time ? 'default' : 'ghost'}
													size="sm"
													aria-pressed={choice.time === time}
													class="tabular-nums pointer-coarse:h-11"
													onclick={() => {
														pickTime(time);
														pickerOpen = false;
													}}
												>
													{formatWallClockTime(time)}
												</Button>
											{/each}
										</div>
									{/if}
								</div>
							</Popover.Content>
						</Popover.Root>
					</div>
				</div>

				<div class="-mx-2 mt-2 min-h-0 flex-1 sm:overflow-y-auto">
					{#if postsQuery.isError}
						<div class="px-2">
							<InlineNotice tone="error" message={m.calendar_failed_load()} />
							<Button variant="ghost" size="sm" onclick={() => postsQuery.refetch()}>
								{m.common_retry()}
							</Button>
						</div>
					{:else if postsQuery.data && freeTimes.ready && rows.length === 0}
						<p class="px-2 py-2 text-muted-foreground">{m.compose_schedule_empty_day()}</p>
					{/if}
					<ul>
						{#each rows as row (row.key)}
							<li>
								{#if row.post}
									<div class="day-row">
										<time datetime={row.at} class="text-muted-foreground tabular-nums">
											{formatClockTime(row.at, timezone)}
										</time>
										<span class="min-w-0 truncate">{row.post.title}</span>
										{#if row.post.draft}
											<span class="ms-auto shrink-0 text-xs text-muted-foreground">
												{m.activity_status_draft()}
											</span>
										{/if}
									</div>
								{:else}
									<button
										type="button"
										class={['day-row slot', row.well && !row.chosen && 'well']}
										aria-pressed={row.chosen}
										onclick={() => pickTime(row.time)}
									>
										<time datetime={row.at} class="tabular-nums">
											{formatWallClockTime(row.time)}
										</time>
										<span class="min-w-0 truncate">
											{row.chosen
												? m.compose_schedule_this_post()
												: row.well
													? m.compose_schedule_good_time()
													: m.compose_schedule_free_slot()}
										</span>
										{#if row.chosen}
											<ThemeIcon role="check" class="ms-auto size-4 shrink-0" />
										{:else if row.well}
											<ThemeIcon role="analytics" class="ms-auto size-4 shrink-0 text-primary" />
										{/if}
									</button>
								{/if}
							</li>
						{/each}
					</ul>
				</div>

				{#if randomDelayOptions.length > 0}
					<div class="mt-2 flex items-center justify-between gap-3 text-muted-foreground">
						<span>{m.compose_randomize_time()}</span>
						<Select.Root type="single" bind:value={delayOverride}>
							<Select.Trigger
								class="-me-2 w-auto border-transparent bg-transparent px-2 text-muted-foreground hover:text-foreground"
								aria-label={m.compose_randomize_time()}
							>
								{formatRandomDelay(delayMinutes)}
							</Select.Trigger>
							<Select.Content align="end">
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
				{/if}
			</section>
		</div>

		<div
			class="flex shrink-0 flex-col gap-3 border-t px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:min-h-17 sm:flex-row sm:items-center sm:justify-between sm:px-5"
		>
			<div class="min-w-0">
				<p id="schedule-readback" aria-live="polite" data-testid="schedule-readback">
					{#if submitError || problem}
						<span class="text-destructive">{submitError || problem}</span>
					{:else if readback}
						<span class="font-medium">{readback}</span>
						<span class="text-muted-foreground">{distance}</span>
					{:else}
						<span class="text-muted-foreground">
							{unread ? m.compose_parse_time_failed() : m.compose_select_date_time()}
						</span>
					{/if}
				</p>
				{#if note && mode !== 'schedule'}
					<p class="text-xs text-muted-foreground">
						{note}
						{#if onConnect}
							{@render leaveFor(m.common_connect(), onConnect)}
						{:else if onFix}
							{@render leaveFor(m.compose_go_to_issue(), onFix)}
						{/if}
					</p>
				{/if}
			</div>
			<div class="flex shrink-0 items-center justify-end gap-2">
				{#if hadSchedule}
					<Button
						type="button"
						variant="ghost"
						class="pointer-coarse:h-11"
						disabled={busy}
						onclick={clear}
					>
						{scheduled ? m.compose_clear_schedule() : m.compose_clear_date()}
					</Button>
				{/if}
				<Button
					type="button"
					variant="ghost"
					class="max-sm:hidden pointer-coarse:h-11"
					onclick={() => (open = false)}
				>
					{m.common_cancel()}
				</Button>
				<Button
					type="button"
					onclick={confirm}
					class="max-sm:flex-1 pointer-coarse:h-11"
					disabled={!canConfirm}
				>
					{#if busy}
						<ProtectedIcon icon="loading" class="size-4 animate-spin motion-reduce:animate-none" />
					{/if}
					{mode === 'plan' ? m.compose_schedule_save_plan() : (submitLabel ?? m.compose_schedule())}
				</Button>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>

<style>
	.date-picker :global([role='gridcell']),
	.date-picker :global([data-calendar-head-cell]) {
		width: calc(100% / 7);
	}
	.date-picker :global([role='gridcell']),
	.date-picker :global([data-bits-day]) {
		height: 2.5rem;
	}
	.date-picker :global([data-calendar-grid-row]) {
		margin-top: 0;
	}

	.day-row {
		display: flex;
		width: 100%;
		min-height: 2.25rem;
		align-items: center;
		gap: 0.75rem;
		border-radius: var(--radius-md);
		padding-inline: 0.5rem;
		text-align: start;
	}
	.day-row time {
		min-width: 4.25rem;
		flex-shrink: 0;
	}
	.slot {
		color: var(--muted-foreground);
		cursor: pointer;
	}
	.slot time,
	.slot.well {
		color: var(--foreground);
	}
	.slot:hover {
		background: var(--accent);
		color: var(--accent-foreground);
	}
	.slot[aria-pressed='true'] {
		background: color-mix(in oklch, var(--primary) 12%, transparent);
		color: var(--foreground);
		font-weight: 500;
	}
	.slot:focus-visible {
		outline: 2px solid var(--ring);
		outline-offset: -2px;
	}
	/* On a phone, weeks that are over would push the chosen day off the screen. */
	@media (max-width: 639px) {
		.date-picker
			:global(
				tbody
					[data-calendar-grid-row]:not(:has([data-bits-day]:not([data-disabled]))):not(:last-child)
			) {
			display: none;
		}
	}
	@media (pointer: coarse) {
		.day-row {
			min-height: 2.75rem;
		}
		.date-picker :global([role='gridcell']),
		.date-picker :global([data-bits-day]) {
			height: 2.75rem;
		}
	}
</style>
