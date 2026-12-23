<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import {
		monthDays,
		startOfWeek,
		weekDays,
		type CalendarDay
	} from '#lib/calendar/calendar-days.ts';
	import {
		CalendarDrag,
		type MoveKey,
		type MovePoint,
		type MoveTarget
	} from '#lib/calendar/calendar-drag.svelte.ts';
	import FilterMenu from '#lib/calendar/filter-menu.svelte';
	import { CalendarFilters } from '#lib/calendar/calendar-filters.svelte.ts';
	import { formatDay, formatDayRange } from '#lib/calendar/calendar-format.ts';
	import {
		accountBadge,
		calendarItem,
		platformLabel,
		postStateLabel,
		type CalendarAccount,
		type CalendarItem
	} from '#lib/calendar/calendar-item.ts';
	import { calendarRequestRange } from '#lib/calendar/calendar-range.ts';
	import { CalendarSource } from '#lib/calendar/calendar-source.svelte.ts';
	import CalendarToolbar, { type CalendarMode } from '#lib/calendar/calendar-toolbar.svelte';
	import type { CalendarView } from '#lib/calendar/calendar-view.ts';
	import CompactCalendar from '#lib/calendar/compact-calendar.svelte';
	import DayPopover from '#lib/calendar/day-popover.svelte';
	import { draftDrag } from '#lib/calendar/draft-drag.svelte.ts';
	import { canDropDraft, defaultDraftTime, DRAFT_DRAG_TYPE } from '#lib/calendar/draft-plan.ts';
	import MonthGrid from '#lib/calendar/month-grid.svelte';
	import MoveCard from '#lib/calendar/move-card.svelte';
	import WeekGrid from '#lib/calendar/week-grid.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import { freePostingTimes, postingTimesForDay } from '#lib/components/compose/schedule-slots.ts';
	import {
		isFutureSchedule,
		workspaceClock,
		workspaceScheduleFromISO,
		workspaceScheduleMoveToDate,
		workspaceScheduleToISO
	} from '#lib/components/compose/schedule-timezone.ts';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import PublicationViewSwitch from '#lib/components/publication-view-switch.svelte';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { formatClockTime } from '#lib/relative-time.ts';
	import { createCollection } from '#lib/scratchpad/collection.svelte.ts';
	import Undated from '#lib/scratchpad/undated.svelte';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { workspaceColor } from '#lib/workspace-color.ts';
	import { postingSchedulesQueryOptions } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { createQuery } from '@tanstack/svelte-query';
	import { onDestroy, tick } from 'svelte';

	/** Below this the grid gives way to a date picker with the day under it. */
	const GRID_WIDTH = 672;
	const STEP_MINUTES = 15;

	const filters = new CalendarFilters();
	let mode = $state<CalendarMode>('month');
	let chosenKey = $state('');
	let focusedKey = $state('');
	let pendingFocus = '';
	let width = $state(0);
	let content = $state<HTMLElement>();
	let weekScroller = $state<HTMLElement>();
	let dayOpen = $state(false);
	let openedDay = $state('');
	let dayAnchor = $state<HTMLElement | null>(null);
	let draftTarget = $state.raw<MoveTarget | null>(null);
	let now = $state(Date.now());
	$effect(() => {
		const timer = setInterval(() => (now = Date.now()), 30_000);
		return () => clearInterval(timer);
	});

	const workspaces = $derived(workspaceCtx.workspaces);
	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const settingsLoaded = $derived(workspaceCtx.settingsWorkspaceID === workspaceId);
	const timeZone = $derived(settingsLoaded ? workspaceCtx.settings.timezone || 'UTC' : 'UTC');
	const clock = $derived(workspaceClock(timeZone, new Date(now)));
	const todayKey = $derived(clock.date.toString());
	const today = $derived.by(() => {
		void todayKey;
		return workspaceClock(timeZone).date;
	});
	const activeWorkspaceIds = $derived(
		filters.workspaceIds.length ? filters.workspaceIds : workspaces.map(({ id }) => id)
	);

	let cursor = $state.raw(workspaceClock('UTC').date);
	let initialized = '';
	$effect(() => {
		const key = workspaceCtx.settingsReady ? `${workspaceId}|${timeZone}` : '';
		if (!key || key === initialized) return;
		initialized = key;
		cursor = workspaceClock(timeZone).date;
	});

	const days = $derived(
		mode === 'week'
			? weekDays(cursor, workspaceCtx.weekStartsOn, today)
			: monthDays(cursor, workspaceCtx.weekStartsOn, today)
	);
	const range = $derived(calendarRequestRange(days[0].date, days[days.length - 1].date, timeZone));
	const title = $derived(
		mode === 'month'
			? formatDay(cursor, { month: 'long', year: 'numeric' })
			: formatDayRange(days[0].date, days[6].date, today)
	);
	const atToday = $derived(
		mode === 'week'
			? days.some((day) => day.today)
			: cursor.year === today.year && cursor.month === today.month
	);
	const thisWeek = $derived.by(() => {
		const end = startOfWeek(today, workspaceCtx.weekStartsOn).add({ days: 7 });
		return new Set(
			days.filter((day) => !day.past && day.date.compare(end) < 0).map((day) => day.key)
		);
	});

	const source = new CalendarSource({
		range: () => range,
		workspaceIds: () => activeWorkspaceIds,
		key: () =>
			`${range.from}|${range.before}|${activeWorkspaceIds.join(',')}|${workspaces.length}|${timeZone}`,
		timeZone: () => timeZone,
		formatInstant: (at) =>
			new Date(at).toLocaleString(getLocaleTag(), {
				weekday: 'short',
				month: 'short',
				day: 'numeric',
				hour: 'numeric',
				minute: '2-digit',
				timeZone
			})
	});

	const allItems = $derived(
		source.publications
			.flatMap((publication) => {
				const id = publication.workspace_id;
				return (
					calendarItem(publication, {
						timeZone,
						accounts: source.accounts[id] ?? [],
						canEdit: Boolean(workspaces.find((workspace) => workspace.id === id)?.can_edit),
						// Other workspaces' settings are not loaded; they show their stored review state.
						requiresReview:
							id === workspaceId &&
							settingsLoaded &&
							workspaceCtx.savedSettings.require_client_review
					}) ?? []
				);
			})
			.sort((a, b) => a.minutes - b.minutes || a.title.localeCompare(b.title))
	);
	const itemsByDay = $derived(
		Map.groupBy(
			allItems.filter((item) => filters.matches(item)),
			(item) => item.dayKey
		)
	);
	const mixedWorkspaces = $derived(new Set(allItems.map((item) => item.workspaceId)).size > 1);
	const accounts = $derived.by(() => {
		const byId = new Map<string, CalendarAccount>();
		for (const id of activeWorkspaceIds)
			for (const account of source.accounts[id] ?? []) byId.set(account.id, accountBadge(account));
		for (const item of allItems)
			for (const account of item.accounts) if (!byId.has(account.id)) byId.set(account.id, account);
		return [...byId.values()].sort((a, b) => a.label.localeCompare(b.label));
	});
	const platforms = $derived(
		[...new Set(accounts.map((account) => account.platform).filter(Boolean))].sort((a, b) =>
			platformLabel(a).localeCompare(platformLabel(b))
		)
	);
	$effect(() => {
		if (source.ready && filters.platform !== 'all' && !platforms.includes(filters.platform))
			filters.platform = 'all';
	});
	$effect(() => {
		const known = filters.workspaceIds.filter((id) =>
			workspaces.some((workspace) => workspace.id === id)
		);
		if (known.length !== filters.workspaceIds.length) filters.workspaceIds = known;
	});
	const filteredEmpty = $derived(
		source.ready && filters.count > 0 && !days.some((day) => itemsByDay.has(day.key))
	);

	// Tentative notes belong to the current workspace's editors and are not posts, so any filter
	// that narrows posts hides them.
	const canPlan = $derived(
		Boolean(workspaceCtx.currentWorkspace?.can_edit) && activeWorkspaceIds.includes(workspaceId)
	);
	const collection = createCollection(() => (canPlan ? workspaceId : ''));

	const schedules = createQuery(() => ({
		...postingSchedulesQueryOptions(schedulingQueryAPI, workspaceId),
		enabled: canPlan && Boolean(workspaceId)
	}));
	const freeSlots = $derived.by(() => {
		const slots = new Map<string, string[]>();
		if (!schedules.data || !canPlan || !settingsLoaded) return slots;
		const inherited = workspaceCtx.settings.random_delay_minutes;
		const occupied = source.publications
			.filter((post) => post.status === 'scheduled' && post.workspace_id === workspaceId)
			.map((post) => ({
				at: post.scheduled_at ?? '',
				randomDelayMinutes: post.random_delay_minutes ?? inherited
			}));
		for (const day of days)
			if (!day.past)
				slots.set(
					day.key,
					freePostingTimes(postingTimesForDay(schedules.data, day.date), day.date, occupied, {
						timezone: timeZone,
						randomDelayMinutes: inherited,
						now
					})
				);
		return slots;
	});

	const clockTime = (minutes: number) =>
		`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

	/** The instant a post would get, or nothing when that moment has passed or does not exist. */
	function moveTarget(day: CalendarDay | undefined, minutes: number, from = ''): MoveTarget | null {
		if (!day || day.past) return null;
		const time = clockTime(minutes);
		const sameClock = from && workspaceScheduleFromISO(from, timeZone)?.time === time;
		const at = sameClock
			? workspaceScheduleMoveToDate(from, day.date, timeZone)
			: workspaceScheduleToISO(day.date, time, timeZone);
		if (!at || at === from || !isFutureSchedule(at)) return null;
		return {
			day,
			minutes,
			at,
			label: `${formatDay(day.date, { weekday: 'short' })} ${day.date.day}, ${formatClockTime(at, timeZone)}`
		};
	}

	function dayTarget(day: CalendarDay | undefined, currentTime: string, from = '') {
		if (!day) return null;
		if (from && workspaceScheduleFromISO(from, timeZone)?.date.toString() === day.key) return null;
		const time = defaultDraftTime(day.key, todayKey, clock.minutes, currentTime);
		return time
			? moveTarget(day, Number(time.slice(0, 2)) * 60 + Number(time.slice(3)), from)
			: null;
	}

	function targetAt({ x, y, top }: MovePoint, currentTime: string, from = ''): MoveTarget | null {
		if (mode === 'month') {
			const cell = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-calendar-day]');
			return dayTarget(
				days.find((day) => day.key === cell?.dataset.calendarDay),
				currentTime,
				from
			);
		}
		if (!weekScroller) return null;
		const view = weekScroller.getBoundingClientRect();
		if (x < view.left || x > view.right || y < view.top || y > view.bottom) return null;
		const column = [...weekScroller.querySelectorAll<HTMLElement>('[data-week-column]')].find(
			(element) => {
				const bounds = element.getBoundingClientRect();
				return x >= bounds.left && x < bounds.right;
			}
		);
		if (!column) return null;
		const bounds = column.getBoundingClientRect();
		const exact = ((top - bounds.top) / bounds.height) * 24 * 60;
		const minutes = Math.min(
			24 * 60 - STEP_MINUTES,
			Math.max(0, Math.round(exact / STEP_MINUTES) * STEP_MINUTES)
		);
		return moveTarget(
			days.find((day) => day.key === column.dataset.weekColumn),
			minutes,
			from
		);
	}

	const drag = new CalendarDrag({
		resolve: (item, point) => targetAt(point, clockTime(item.minutes), item.occursAt),
		step: stepTarget,
		drop: (item, target) => {
			void source.move(item, target.at);
		},
		chip: (key) =>
			content?.querySelector<HTMLElement>(`[data-calendar-key="${CSS.escape(key)}"]`) ?? null,
		scroller: () => (mode === 'week' ? weekScroller : undefined)
	});
	onDestroy(() => drag.destroy());

	function stepTarget(item: CalendarItem, from: MoveTarget | null, key: MoveKey) {
		const start = days.findIndex((day) => day.key === (from?.day.key ?? item.dayKey));
		const minutes = from?.minutes ?? item.minutes;
		const rtl = document.documentElement.dir === 'rtl';
		const forward = key === 'ArrowDown' || key === (rtl ? 'ArrowLeft' : 'ArrowRight') ? 1 : -1;
		const vertical = key === 'ArrowUp' || key === 'ArrowDown';
		if (mode === 'week' && vertical) {
			const next =
				forward > 0
					? (Math.floor(minutes / STEP_MINUTES) + 1) * STEP_MINUTES
					: (Math.ceil(minutes / STEP_MINUTES) - 1) * STEP_MINUTES;
			return next < 0 || next >= 24 * 60 ? null : moveTarget(days[start], next, item.occursAt);
		}
		const day = days[start + forward * (vertical ? 7 : 1)];
		return mode === 'week'
			? moveTarget(day, minutes, item.occursAt)
			: dayTarget(day, clockTime(item.minutes), item.occursAt);
	}

	const target = $derived(drag.target ?? draftTarget);
	const announcement = $derived(
		drag.item && !drag.card && drag.target
			? m.calendar_move_target({ date: drag.target.label })
			: ''
	);
	$effect(() => {
		if (!announcement) return;
		void tick().then(() =>
			content?.querySelector('[data-calendar-ghost]')?.scrollIntoView({ block: 'nearest' })
		);
	});

	// Escape or a drop outside the calendar ends the sidebar drag without a drop event here.
	$effect(() => {
		if (!draftDrag.current) draftTarget = null;
	});

	function draftOver(event: DragEvent) {
		const draft = draftDrag.current;
		if (
			!event.dataTransfer?.types.includes(DRAFT_DRAG_TYPE) ||
			!draft ||
			!canDropDraft(
				draft,
				workspaceId,
				activeWorkspaceIds,
				Boolean(workspaceCtx.currentWorkspace?.can_edit)
			)
		)
			return;
		const currentTime = draft.scheduledAt
			? (workspaceScheduleFromISO(draft.scheduledAt, timeZone)?.time ?? '')
			: '';
		const point = { x: event.clientX, y: event.clientY, top: event.clientY };
		const next = targetAt(point, currentTime, draft.scheduledAt);
		if (next?.at !== draftTarget?.at) draftTarget = next;
		if (!next) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = 'move';
	}

	function draftDrop(event: DragEvent) {
		const draft = draftDrag.current;
		if (!draft || event.dataTransfer?.getData(DRAFT_DRAG_TYPE) !== draft.id) return;
		event.preventDefault();
		draftOver(event);
		const place = draftTarget;
		draftDrag.current = null;
		draftTarget = null;
		if (place) void source.plan(draft, place.at);
	}

	function create(day: CalendarDay, time = '') {
		if (day.past) return void showToast(m.calendar_past_date(), 'error');
		dayOpen = false;
		const params = new URLSearchParams({ date: day.key });
		if (time) params.set('time', time);
		const target =
			filters.workspaceIds.length === 1
				? filters.workspaceIds[0]
				: workspaceId || activeWorkspaceIds[0];
		if (target) params.set('workspace_id', target);
		void goto(resolve(`?${params.toString()}`));
	}

	const view: CalendarView = {
		get timeZone() {
			return timeZone;
		},
		get nowMinutes() {
			return clock.minutes;
		},
		get canCreate() {
			return canPlan;
		},
		get target() {
			return target;
		},
		drag,
		itemsOn: (day) => itemsByDay.get(day) ?? [],
		notesOn: (day) => (canPlan && !filters.narrowsPosts ? (collection.byDay.get(day) ?? []) : []),
		noteTitle: collection.title,
		slotsOn: (day) => freeSlots.get(day.key) ?? [],
		time: (item) => formatClockTime(item.occursAt, timeZone),
		describe: (item) =>
			[
				formatClockTime(item.occursAt, timeZone),
				postStateLabel(item.state),
				item.platforms.map(platformLabel).join(', '),
				workspaces.length > 1
					? (workspaces.find(({ id }) => id === item.workspaceId)?.name ?? '')
					: '',
				item.movable ? m.calendar_move_hint() : ''
			]
				.filter(Boolean)
				.join('. '),
		workspaceColor: (item) => {
			const workspace = workspaces.find(({ id }) => id === item.workspaceId);
			return mixedWorkspaces && workspace ? workspaceColor(workspace) : '';
		},
		saving: (item) => source.saving.has(item.id),
		open: (item) => {
			dayOpen = false;
			void goto(resolveAppPath(item.href));
		},
		create,
		openDay: (day, anchor) => {
			openedDay = day.key;
			dayAnchor = anchor;
			dayOpen = true;
		}
	};

	const chosen = $derived(
		days.find((day) => day.key === chosenKey) ??
			days.find((day) => day.today) ??
			days.find((day) => !day.outsideMonth) ??
			days[0]
	);
	const tabStop = $derived(days.some((day) => day.key === focusedKey) ? focusedKey : chosen.key);

	function page(delta: number) {
		dayOpen = false;
		drag.cancel(false);
		cursor =
			mode === 'month'
				? cursor.set({ day: 1 }).add({ months: delta })
				: cursor.add({ weeks: delta });
	}

	function changeMode(next: CalendarMode) {
		if (next === mode) return;
		dayOpen = false;
		drag.cancel(false);
		// Week opens on the day someone was looking at, and Month on the month they asked for.
		if (next === 'week') cursor = chosen.date;
		mode = next;
	}

	function goToToday() {
		dayOpen = false;
		cursor = today;
		chosenKey = todayKey;
		focusedKey = todayKey;
	}

	async function moveDateFocus(event: KeyboardEvent, day: CalendarDay) {
		const index = days.findIndex((entry) => entry.key === day.key);
		const row = Math.floor(index / 7) * 7;
		const next = new Map([
			['ArrowLeft', index - 1],
			['ArrowRight', index + 1],
			['ArrowUp', index - 7],
			['ArrowDown', index + 7],
			['Home', row],
			['End', row + 6]
		]).get(event.key);
		if (next === undefined) return;
		event.preventDefault();
		const date = day.date.add({ days: next - index });
		focusedKey = date.toString();
		if (!days[next]) {
			pendingFocus = focusedKey;
			cursor = date;
			return;
		}
		await tick();
		focusDate(focusedKey);
	}

	function focusDate(key: string) {
		content?.querySelector<HTMLButtonElement>(`[data-calendar-date="${key}"]`)?.focus();
	}
	$effect(() => {
		if (!source.ready || !pendingFocus) return;
		void tick().then(() => {
			const active = document.activeElement;
			if (active === document.body || active?.hasAttribute('data-calendar-date'))
				focusDate(pendingFocus);
			pendingFocus = '';
		});
	});

	/** Title, views and controls share a row once they fit. */
	const oneRow = $derived((width || window.innerWidth) >= 940);
	const compact = $derived((width || window.innerWidth) < GRID_WIDTH);
</script>

<svelte:head>
	<title>{m.common_posts()} · {m.common_calendar()} · {appBranding.profile.display_name}</title>
</svelte:head>

{#snippet toolbar()}
	<CalendarToolbar
		{title}
		{timeZone}
		{mode}
		{atToday}
		canManage={workspaceCtx.currentWorkspace?.role === 'admin'}
		refreshing={source.loading}
		stacked={compact}
		onmode={changeMode}
		onpage={page}
		ontoday={goToToday}
		onrefresh={() => void source.load(true)}
	>
		{#if canPlan && workspaceCtx.settingsReady}
			{#key workspaceId}<Undated
					{collection}
					{workspaceId}
					today={todayKey}
					{timeZone}
					selectedDate={chosenKey}
				/>{/key}
		{/if}
		<FilterMenu labelled={compact || width >= 1080} {filters} {workspaces} {platforms} {accounts} />
	</CalendarToolbar>
{/snippet}

<div class="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
	<PageContainer
		contentLayout="fill"
		width="full"
		title={m.common_posts()}
		actions={oneRow ? toolbar : undefined}
		navigation={oneRow ? undefined : toolbar}
	>
		{#snippet views()}<PublicationViewSwitch view="calendar" />{/snippet}

		{#if source.error && source.ready}
			<AppToast
				message={source.error}
				tone="error"
				actionLabel={m.common_retry()}
				onAction={() => void source.load(true)}
			/>
		{/if}
		<p class="sr-only" role="status">{announcement}</p>

		<div
			bind:this={content}
			bind:clientWidth={width}
			data-calendar-content
			class={['flex min-h-0 flex-1 flex-col', compact && 'overflow-y-auto']}
		>
			{#if !source.ready && source.error}
				<EmptyState
					themeIconRole="calendar"
					title={m.calendar_failed_load()}
					description={source.error.replace(m.calendar_failed_load(), '').trim() || undefined}
					actionLabel={m.common_retry()}
					onAction={() => void source.load(true)}
					variant="muted"
				/>
			{:else if !source.ready}
				<PageLoading layout="calendar" label={m.common_loading()} />
			{:else}
				{#if filteredEmpty}
					<InlineNotice
						tone="info"
						class="mb-3 shrink-0 flex-col items-stretch sm:flex-row sm:items-center"
						message={m.calendar_no_matching_body()}
					>
						{#snippet actions()}
							<Button variant="outline" size="sm" onclick={() => filters.clear()}
								>{m.common_clear_filters()}</Button
							>
						{/snippet}
					</InlineNotice>
				{/if}
				{#if compact}
					<CompactCalendar
						{view}
						{days}
						selected={chosen}
						{tabStop}
						label={mode === 'week' ? m.calendar_week_grid() : m.calendar_month_grid()}
						onselect={(day) => {
							chosenKey = day.key;
							focusedKey = day.key;
						}}
						onkeydown={(event, day) => void moveDateFocus(event, day)}
						onpage={page}
					/>
				{:else if mode === 'month'}
					<MonthGrid {view} {days} {thisWeek} ondraftover={draftOver} ondraftdrop={draftDrop} />
				{:else}
					<WeekGrid
						{view}
						{days}
						bind:scroller={weekScroller}
						ondraftover={draftOver}
						ondraftdrop={draftDrop}
					/>
				{/if}
			{/if}
		</div>
	</PageContainer>
</div>

<MoveCard {drag} time={drag.card ? view.time(drag.card.item) : ''} />
<DayPopover
	{view}
	day={days.find((day) => day.key === openedDay)}
	anchor={dayAnchor}
	side={mode === 'month' ? 'right' : 'bottom'}
	bind:open={dayOpen}
/>
