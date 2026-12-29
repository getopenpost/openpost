<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page as appPage } from '$app/state';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import {
		dayOfWeek,
		monthDays,
		rollingDays,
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
		asSentences,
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
	import { createFreeTimes } from '#lib/calendar/free-times.svelte.ts';
	import MonthGrid from '#lib/calendar/month-grid.svelte';
	import MoveCard from '#lib/calendar/move-card.svelte';
	import PlanBar from '#lib/calendar/plan-bar.svelte';
	import PlanDays from '#lib/calendar/plan-days.svelte';
	import { land, placesOf, travel } from '#lib/calendar/plan-flight.ts';
	import PlanGhostMenu from '#lib/calendar/plan-ghost-menu.svelte';
	import PlanHint from '#lib/calendar/plan-hint.svelte';
	import SlotMenu from '#lib/calendar/slot-menu.svelte';
	import { createSlotOffers, type SlotOffer } from '#lib/calendar/slot-offers.svelte.ts';
	import WeekGrid from '#lib/calendar/week-grid.svelte';
	import { WeekPlan } from '#lib/calendar/week-plan.svelte.ts';
	import AppToast from '#lib/components/app-toast.svelte';
	import {
		isFutureSchedule,
		parseScheduleDateParam,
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
	import { ideate } from '#lib/post-builder/ideate.svelte.ts';
	import { publicationBuilderConfigQuery } from '#lib/query/publication-builds.ts';
	import { formatClockTime } from '#lib/relative-time.ts';
	import { createCollection } from '#lib/scratchpad/collection.svelte.ts';
	import Undated from '#lib/scratchpad/undated.svelte';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { workspaceColor } from '#lib/workspace-color.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { createQuery } from '@tanstack/svelte-query';
	import { onDestroy, tick, untrack } from 'svelte';

	/** Below this the grid gives way to a date picker with the day under it. */
	const GRID_WIDTH = 672;
	const STEP_MINUTES = 15;

	const filters = new CalendarFilters();
	let mode = $state<CalendarMode>('month');
	let chosenKey = $state('');
	let focusedKey = $state('');
	let pendingFocus = '';
	let width = $state(0);
	const compact = $derived((width || window.innerWidth) < GRID_WIDTH);
	const planning = $derived.by(() => plan.active);
	let content = $state<HTMLElement>();
	let surface = $state<HTMLElement>();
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
	const activeWorkspaceIds = $derived(filters.workspaceIds ?? (workspaceId ? [workspaceId] : []));

	let cursor = $state.raw(workspaceClock('UTC').date);
	let initialized = '';
	$effect(() => {
		const linked = parseScheduleDateParam(appPage.url.searchParams.get('date'));
		const key = workspaceCtx.settingsReady ? `${workspaceId}|${timeZone}|${linked ?? ''}` : '';
		if (!key || key === initialized) return;
		initialized = key;
		// "See it in Calendar" names the day; anything else starts at today.
		cursor = linked ?? workspaceClock(timeZone).date;
		chosenKey = focusedKey = cursor.toString();
		pendingFocus = '';
		dayOpen = false;
	});

	/** A plan runs over the coming days, so its weeks start where it does. */
	const listsDays = $derived(compact && planning);
	const shownMode = $derived<CalendarMode>(listsDays ? 'week' : mode);
	const days = $derived(
		planning && shownMode === 'week'
			? rollingDays(cursor, today)
			: mode === 'week'
				? weekDays(cursor, workspaceCtx.weekStartsOn, today)
				: monthDays(cursor, workspaceCtx.weekStartsOn, today)
	);
	const range = $derived(calendarRequestRange(days[0].date, days[days.length - 1].date, timeZone));
	const title = $derived(
		shownMode === 'month'
			? formatDay(cursor, { month: 'long', year: 'numeric' })
			: formatDayRange(days[0].date, days[6].date, today)
	);
	const atToday = $derived(
		shownMode === 'week'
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

	const workspaceById = $derived(new Map(workspaces.map((workspace) => [workspace.id, workspace])));
	const allItems = $derived(
		source.publications
			.flatMap((publication) => {
				const id = publication.workspace_id;
				return (
					calendarItem(publication, {
						timeZone,
						accounts: source.accounts[id] ?? [],
						canEdit: Boolean(workspaceById.get(id)?.can_edit),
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
	/** A ghost stands in for its draft until the saved post is where the ghost was. */
	const shownItems = $derived.by(() => {
		const { ghosts } = plan;
		if (!ghosts.length) return allItems.filter((item) => filters.matches(item));
		const saved = plan.open
			? null
			: new Map(allItems.map(({ id, occursAt }) => [id, Date.parse(occursAt)]));
		const standing = new Map(
			ghosts
				.filter((ghost) => saved?.get(ghost.id) !== Date.parse(ghost.occursAt))
				.map((ghost) => [ghost.id, ghost])
		);
		return [
			...allItems.filter((item) => !standing.has(item.id) && filters.matches(item)),
			...standing.values()
		].sort((a, b) => a.minutes - b.minutes || a.title.localeCompare(b.title));
	});
	const itemsByDay = $derived(Map.groupBy(shownItems, (item) => item.dayKey));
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
		const chosen = filters.workspaceIds;
		if (!chosen) return;
		const known = chosen.filter((id) => workspaces.some((workspace) => workspace.id === id));
		if (known.length !== chosen.length) filters.workspaceIds = known.length ? known : null;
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

	let slotMenu = $state<SlotMenu>();

	const plan = new WeekPlan({
		workspaceId: () => workspaceId,
		owner: () => $auth.user?.id ?? '',
		timeZone: () => timeZone,
		enabled: () => canPlan && settingsLoaded && workspaceCtx.settingsReady,
		drafts: () => collection.allDrafts,
		draftsReady: () => !collection.pending,
		accounts: () => source.accounts[workspaceId] ?? [],
		now: () => now,
		randomDelayMinutes: () => workspaceCtx.settings.random_delay_minutes,
		history: source.history,
		reload: () => source.load(true),
		travel: (change) => {
			const root = content;
			if (!root) return change();
			const from = placesOf(root);
			change();
			void tick().then(() => travel(root, from, draftOrigin));
		}
	});
	const freeTimes = createFreeTimes(
		() => ({
			workspaceId,
			from: days[0].key,
			to: days[days.length - 1].key,
			enabled: canPlan && settingsLoaded
		}),
		() => now
	);
	let planButton = $state<HTMLElement | null>(null);
	/** A draft lifts off the list it is in, or comes from the button that asked for the plan. */
	let origin: DOMRect | undefined;
	function draftOrigin(key: string): DOMRect | undefined {
		const row = document
			.querySelector(
				`[data-testid="sidebar-draft-list"] a[href$="/publications/${CSS.escape(key.slice('plan:'.length))}"]`
			)
			?.getBoundingClientRect();
		return row?.width && row.top < window.innerHeight ? row : origin;
	}
	onDestroy(land);

	/** The plan starts today, or on the first day of a later period someone is looking at. */
	function planWeek(only: readonly string[] = []) {
		origin = planButton?.getBoundingClientRect();
		const first = days.find((day) => !day.past && !day.outsideMonth)?.date;
		const start = only.length || !first ? today : first;
		dayOpen = false;
		cursor = start;
		plan.begin(start, only);
	}
	function closePlan() {
		plan.cancel();
		void tick().then(() => planButton?.focus());
	}
	// A plan that survived a visit to a post is shown from its first day.
	$effect(() => {
		if (!planning) return;
		untrack(() => {
			if (plan.start) cursor = plan.start;
		});
	});
	// Lists of drafts lead here: "?plan=1" for the week, or the drafts to place.
	let answered = '';
	$effect(() => {
		const asked = appPage.url.searchParams.get('plan') ?? '';
		if (!asked) answered = '';
		// Starting a plan loads other days, which must not start it again.
		if (!asked || asked === answered || !canPlan || !workspaceCtx.settingsReady || !source.ready)
			return;
		answered = asked;
		untrack(() => {
			planWeek(asked === '1' ? [] : asked.split(',').filter(Boolean));
			void goto(resolveAppPath('/calendar'), {
				replace: true,
				reset: false
			});
		});
	});

	const builder = createQuery(() => publicationBuilderConfigQuery());
	const offers = createSlotOffers({
		enabled: () => canPlan && (plan.phase === 'done' || (plan.open && plan.empty)),
		workspaceId: () => workspaceId,
		timeZone: () => timeZone,
		// Ideas go to the emptiest days first.
		days: () =>
			plan.days
				.slice(0, 7)
				.toSorted((a, b) => (itemsByDay.get(a)?.length ?? 0) - (itemsByDay.get(b)?.length ?? 0)),
		free: (day) => plan.freeOn(day),
		notes: () => collection.planning,
		onplanned: (draft) => source.show([draft])
	});
	let offerMenu = $state.raw<{ offer: SlotOffer; anchor: HTMLElement }>();
	let offerOpen = $state(false);
	const offersMenu = (offer: SlotOffer) =>
		offer.kind === 'note' && builder.data?.available === true;
	function useOffer(offer: SlotOffer, anchor: HTMLElement) {
		if (!offersMenu(offer)) return void offers.use(offer);
		offerMenu = { offer, anchor };
		offerOpen = true;
	}
	function writeFrom(offer: SlotOffer) {
		if (offer.kind !== 'note') return;
		ideate.show({
			workspaceId,
			contextKey: `plan:${offer.id}`,
			scratchpad: { item_id: offer.id, expected_revision: offer.note.revision },
			input: { workspace_id: workspaceId, account_ids: [], idea: offer.words }
		});
	}

	let ghostMenu = $state<PlanGhostMenu>();
	let leaving = $state(false);
	let bar = $state<HTMLElement | null>(null);
	const inContent = ({ x, y }: MovePoint) => {
		// On a phone the bar lies over the days.
		if (bar && y >= bar.getBoundingClientRect().top) return false;
		const box = content?.getBoundingClientRect();
		return Boolean(box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom);
	};
	/** The ghost the pointer or the keyboard is on, to say why it is there. */
	let hinted = $state.raw<{ key: string; anchor: HTMLElement }>();
	const hintedItem = $derived.by(() =>
		hinted?.anchor.isConnected && !drag.item
			? plan.ghosts.find(({ key }) => key === hinted?.key)
			: undefined
	);
	function hint(event: Event) {
		const { target: element } = event;
		const anchor =
			element instanceof Element && element.closest<HTMLElement>('[data-calendar-key^="plan:"]');
		if (event.type === 'focusin' && anchor && !anchor.matches(':focus-visible')) return;
		hinted = anchor ? { key: anchor.dataset.calendarKey ?? '', anchor } : undefined;
	}
	/** The next ghost takes the focus of one that leaves, or the bar does. */
	function focusAfter(item: CalendarItem) {
		const chips = [
			...(content?.querySelectorAll<HTMLElement>('[data-calendar-key^="plan:"]') ?? [])
		];
		const at = chips.findIndex((chip) => chip.dataset.calendarKey === item.key);
		const next = chips[at + 1] ?? chips[at - 1];
		void tick().then(() => {
			const chip = content?.querySelector<HTMLElement>(
				`[data-calendar-key="${CSS.escape(next?.dataset.calendarKey ?? '')}"]`
			);
			(chip ?? bar?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus();
		});
	}
	function leaveOut(item: CalendarItem) {
		focusAfter(item);
		plan.leaveOut(item.id);
	}
	const planView: CalendarView['plan'] = {
		covers: (day) => plan.covers(day.key),
		weekdayOn: (day) => plan.choices.days.includes(dayOfWeek(day.date)),
		dayOn: (day) => plan.allows(day.key, dayOfWeek(day.date)),
		toggleWeekday: (day) => plan.toggleWeekday(dayOfWeek(day.date)),
		toggleDay: (day) => plan.toggleDay(day.key),
		openGhost: (item, anchor) => ghostMenu?.show(item, anchor),
		keydown: (event, item) => {
			if (event.altKey || event.metaKey || event.ctrlKey || drag.item) return;
			if (event.key === 'l' || event.key === 'L') plan.toggleKept(item.id);
			else if (event.key === 'Delete' || event.key === 'Backspace') leaveOut(item);
			else return;
			event.preventDefault();
		}
	};

	/** The keyboard belongs to the calendar when nothing else is being typed in or is open. */
	function undoKeys(event: KeyboardEvent) {
		if (event.key.toLowerCase() !== 'z' || !(event.metaKey || event.ctrlKey) || event.altKey)
			return;
		const active = document.activeElement;
		// A click on empty page gives the focus to what holds the calendar.
		if (active && surface && !active.contains(surface) && !surface.contains(active)) return;
		if (
			active instanceof HTMLElement &&
			(active.isContentEditable || active.matches('input, textarea, select'))
		)
			return;
		if (event.defaultPrevented || drag.item) return;
		if (document.querySelector('[role="dialog"], [role="menu"]')) return;
		event.preventDefault();
		if (event.shiftKey) source.history.redo();
		else source.history.undo();
	}

	const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
	const clockTime = (minutes: number) =>
		`${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

	const momentLabel = (date: CalendarDay['date'], at: string) =>
		`${formatDay(date, { weekday: 'short' })} ${date.day}, ${formatClockTime(at, timeZone)}`;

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
			label: momentLabel(day.date, at)
		};
	}

	/** A ghost dropped on a day takes the best free time of that day. */
	function ghostTarget(day: CalendarDay | undefined, item: CalendarItem): MoveTarget | null {
		if (!day || day.key === item.dayKey) return null;
		const at = plan.timeOn(item.id, day.key);
		const time = at && workspaceScheduleFromISO(at, timeZone)?.time;
		return time
			? moveTarget(day, minutesOf(time), item.occursAt)
			: dayTarget(day, clockTime(item.minutes), item.occursAt);
	}
	/** On a list of days, a row is a time and the rest of the section is the day. */
	function listTarget({ x, y }: MovePoint, item: CalendarItem): MoveTarget | null {
		const over = document.elementFromPoint(x, y);
		const day = over?.closest<HTMLElement>('[data-plan-day]')?.dataset.planDay;
		const row = over?.closest<HTMLElement>('[data-plan-minutes]');
		const place = days.find(({ key }) => key === day);
		return row && !row.querySelector('[data-calendar-key]')
			? moveTarget(place, Number(row.dataset.planMinutes), item.occursAt)
			: ghostTarget(place, item);
	}

	function dayTarget(day: CalendarDay | undefined, currentTime: string, from = '') {
		if (!day) return null;
		if (from && workspaceScheduleFromISO(from, timeZone)?.date.toString() === day.key) return null;
		const time = defaultDraftTime(day.key, todayKey, clock.minutes, currentTime);
		return time ? moveTarget(day, minutesOf(time), from) : null;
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
		resolve: (item, point) => {
			if (!item.plan) return targetAt(point, clockTime(item.minutes), item.occursAt);
			leaving = !inContent(point);
			if (leaving) return null;
			if (listsDays) return listTarget(point, item);
			if (mode === 'week') return targetAt(point, '', item.occursAt);
			const cell = document
				.elementFromPoint(point.x, point.y)
				?.closest<HTMLElement>('[data-calendar-day]');
			return ghostTarget(
				days.find((day) => day.key === cell?.dataset.calendarDay),
				item
			);
		},
		step: stepTarget,
		drop: (item, target) => {
			if (item.plan) plan.place(item.id, target.at);
			else source.move(item, target.at);
		},
		away: (item, point) => {
			if (item.plan && !inContent(point)) plan.leaveOut(item.id);
		},
		chip: (key) =>
			content?.querySelector<HTMLElement>(`[data-calendar-key="${CSS.escape(key)}"]`) ?? null,
		scroller: () =>
			listsDays
				? leaving
					? undefined
					: document.documentElement
				: mode === 'week'
					? weekScroller
					: undefined,
		get edges() {
			return listsDays
				? () => ({ top: 48, bottom: bar?.getBoundingClientRect().top ?? window.innerHeight })
				: undefined;
		}
	});
	onDestroy(() => drag.destroy());
	// A resize or a workspace switch can replace the grid without a pointerup.
	$effect(() => {
		void compact;
		void range;
		void workspaceId;
		void activeWorkspaceIds;
		untrack(() => drag.cancel(false));
		draftTarget = null;
	});

	function stepTarget(item: CalendarItem, from: MoveTarget | null, key: MoveKey) {
		const start = days.findIndex((day) => day.key === (from?.day.key ?? item.dayKey));
		const minutes = from?.minutes ?? item.minutes;
		const rtl = document.documentElement.dir === 'rtl';
		const forward = key === 'ArrowDown' || key === (rtl ? 'ArrowLeft' : 'ArrowRight') ? 1 : -1;
		const vertical = key === 'ArrowUp' || key === 'ArrowDown';
		if (listsDays && vertical) {
			// The list only shows free times, so the keyboard walks those.
			const at = Date.parse(from?.at ?? item.occursAt);
			const times = plan.openTimes(item.id).filter((time) => Date.parse(time.at) !== at);
			const next =
				forward > 0
					? times.find((time) => Date.parse(time.at) > at)
					: times.findLast((time) => Date.parse(time.at) < at);
			const local = next && workspaceScheduleFromISO(next.at, timeZone);
			return local
				? moveTarget(
						days.find((day) => day.key === next.day),
						minutesOf(local.time),
						item.occursAt
					)
				: null;
		}
		if (mode === 'week' && vertical) {
			const next =
				forward > 0
					? (Math.floor(minutes / STEP_MINUTES) + 1) * STEP_MINUTES
					: (Math.ceil(minutes / STEP_MINUTES) - 1) * STEP_MINUTES;
			return next < 0 || next >= 24 * 60 ? null : moveTarget(days[start], next, item.occursAt);
		}
		const day = days[start + forward * (vertical ? 7 : 1)];
		if (item.plan && shownMode !== 'week') return ghostTarget(day, item);
		if (listsDays) return ghostTarget(day, item);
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

	function cancelDraft() {
		draftTarget = null;
		draftDrag.current = null;
	}

	function draftOver(event: DragEvent) {
		const draft = draftDrag.current;
		if (
			!event.dataTransfer?.types.includes(DRAFT_DRAG_TYPE) ||
			!draft ||
			source.saving.has(draft.id) ||
			!canDropDraft(
				draft,
				workspaceId,
				activeWorkspaceIds,
				Boolean(workspaceCtx.currentWorkspace?.can_edit)
			)
		) {
			draftTarget = null;
			return;
		}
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
		cancelDraft();
		if (!place) return;
		if (plan.open) plan.place(draft.id, place.at);
		else void source.plan(draft, place.at);
	}

	function create(day: CalendarDay, time = '') {
		if (day.past) return void showToast(m.calendar_past_date(), 'error');
		dayOpen = false;
		const params = new URLSearchParams({ date: day.key });
		if (time) params.set('time', time);
		const target =
			activeWorkspaceIds.length === 1
				? activeWorkspaceIds[0]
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
		slotsOn: (day) =>
			!canPlan ? [] : plan.covers(day.key) ? plan.freeOn(day.key) : freeTimes.on(day.key),
		get plan() {
			return plan.open ? planView : null;
		},
		offer: (day, time) => offers.on(day.key, time),
		offersMenu,
		useOffer,
		time: (item) => formatClockTime(item.occursAt, timeZone),
		describe: (item) =>
			asSentences([
				formatClockTime(item.occursAt, timeZone),
				item.plan ? item.plan.reason : postStateLabel(item.state),
				item.plan?.problem ?? '',
				item.platforms.map(platformLabel).join(', '),
				workspaces.length > 1 ? (workspaceById.get(item.workspaceId)?.name ?? '') : '',
				item.movable ? (item.plan ? m.plan_ghost_hint() : m.calendar_move_hint()) : ''
			]),
		workspaceColor: (item) => {
			const workspace = workspaceById.get(item.workspaceId);
			return mixedWorkspaces && workspace ? workspaceColor(workspace) : '';
		},
		saving: (item) => source.saving.has(item.id),
		open: (item) => {
			dayOpen = false;
			void goto(resolveAppPath(item.href));
		},
		create,
		fill: (day, time, anchor) => slotMenu?.show({ date: day.date, time, anchor }),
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
		land();
		cursor =
			shownMode === 'month'
				? cursor.set({ day: 1 }).add({ months: delta })
				: cursor.add({ weeks: delta });
	}

	function changeMode(next: CalendarMode) {
		if (next === mode) return;
		land();
		dayOpen = false;
		drag.cancel(false);
		// Week opens on the day someone was looking at, and Month on the month they asked for.
		if (next === 'week') cursor = plan.start ?? chosen.date;
		mode = next;
	}

	function goToToday() {
		dayOpen = false;
		cursor = (plan.active && plan.start) || today;
		chosenKey = todayKey;
		focusedKey = todayKey;
	}

	async function moveDateFocus(event: KeyboardEvent, day: CalendarDay) {
		const index = days.findIndex((entry) => entry.key === day.key);
		const row = Math.floor(index / 7) * 7;
		const forward = document.documentElement.dir === 'rtl' ? -1 : 1;
		const next = new Map([
			['ArrowLeft', index - forward],
			['ArrowRight', index + forward],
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
</script>

<svelte:head>
	<title>{m.common_posts()} · {m.common_calendar()} · {appBranding.profile.display_name}</title>
</svelte:head>

{#snippet toolbar()}
	<CalendarToolbar
		{title}
		{timeZone}
		mode={shownMode}
		fixed={listsDays}
		{atToday}
		canManage={workspaceCtx.currentWorkspace?.role === 'admin'}
		refreshing={source.loading}
		stacked={compact}
		onmode={changeMode}
		onpage={page}
		ontoday={goToToday}
		onrefresh={() => void source.load(true)}
	>
		{#if canPlan && workspaceCtx.settingsReady && !planning}
			<Button
				bind:ref={planButton}
				variant="outline"
				size="sm"
				disabled={!source.ready}
				onclick={() => planWeek()}
			>
				<ThemeIcon role="calendar" class="size-4" />{m.plan_my_week()}
			</Button>
			{#key workspaceId}
				<Undated {collection} {workspaceId} today={todayKey} {timeZone} selectedDate={chosenKey} />
			{/key}
		{/if}
		<FilterMenu
			labelled={compact || width >= 1080}
			{filters}
			{workspaces}
			{workspaceId}
			{platforms}
			{accounts}
		/>
	</CalendarToolbar>
{/snippet}

<svelte:window
	onblur={cancelDraft}
	onkeydown={(event) => {
		if (event.key === 'Escape' && draftDrag.current) cancelDraft();
		else undoKeys(event);
	}}
/>

<div bind:this={surface} class="flex min-h-0 flex-1 flex-col overflow-clip bg-background">
	<PageContainer
		contentLayout="fill"
		width="full"
		title={m.common_posts()}
		headerActionLayout={oneRow ? 'responsive' : 'inline'}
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
			role="presentation"
			onpointerover={hint}
			onpointerleave={() => (hinted = undefined)}
			onfocusin={hint}
			onfocusout={() => (hinted = undefined)}
			onscrollcapture={() => {
				hinted = undefined;
				land();
			}}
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
							<Button variant="outline" size="sm" onclick={() => filters.clear()}>
								{m.common_clear_filters()}
							</Button>
						{/snippet}
					</InlineNotice>
				{/if}
				{#if listsDays}
					<PlanDays {view} {days} />
				{:else if compact}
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
		{#if planning}
			<PlanBar
				bind:element={bar}
				{plan}
				leaving={leaving && Boolean(drag.item)}
				onclose={closePlan}
			/>
		{/if}
	</PageContainer>
</div>

<MoveCard
	{drag}
	time={drag.card ? (leaving && drag.item ? m.plan_leave_out() : view.time(drag.card.item)) : ''}
/>
{#if hinted && hintedItem}<PlanHint item={hintedItem} anchor={hinted.anchor} />{/if}
<PlanGhostMenu
	bind:this={ghostMenu}
	{plan}
	label={(at) => {
		const local = workspaceScheduleFromISO(at, timeZone);
		return local ? momentLabel(local.date, at) : '';
	}}
	{leaveOut}
/>
<DropdownMenu.Root bind:open={offerOpen}>
	<DropdownMenu.Content
		customAnchor={offerMenu?.anchor}
		aria-label={offerMenu?.offer.words}
		class="w-60"
	>
		<DropdownMenu.Item
			class="min-h-9"
			onSelect={() => offerMenu && void offers.use(offerMenu.offer)}
		>
			<ThemeIcon role="edit" class="size-4" />{m.plan_offer_as_is()}
		</DropdownMenu.Item>
		<DropdownMenu.Item class="min-h-9" onSelect={() => offerMenu && writeFrom(offerMenu.offer)}>
			<ThemeIcon role="sparkles" class="size-4" />{m.plan_offer_write()}
		</DropdownMenu.Item>
	</DropdownMenu.Content>
</DropdownMenu.Root>
<SlotMenu
	bind:this={slotMenu}
	{workspaceId}
	{timeZone}
	enabled={canPlan}
	onpick={plan.open ? (id, at) => plan.place(id, at) : undefined}
	oncreate={({ date, time }) => {
		const day = days.find(({ key }) => key === date.toString());
		if (day) create(day, time);
	}}
/>
<DayPopover
	{view}
	day={days.find((day) => day.key === openedDay)}
	anchor={dayAnchor}
	side={mode === 'month' ? 'right' : 'bottom'}
	bind:open={dayOpen}
/>
