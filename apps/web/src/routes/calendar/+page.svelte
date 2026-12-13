<script lang="ts">
	import { createCollection } from '#lib/scratchpad/collection.svelte.ts';
	import Undated from '#lib/scratchpad/undated.svelte';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { formatClockHour, formatClockTime } from '#lib/relative-time.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import PublicationViewSwitch from '#lib/components/publication-view-switch.svelte';
	import { goto } from '$app/navigation';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { onDestroy, tick, untrack } from 'svelte';
	import { SvelteDate, SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { client, type SocialAccount } from '#lib/api/client.ts';
	import {
		openPostQueryKeys,
		schedulingPublicationsQueryOptions,
		seedPublicationDetail
	} from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { schedulingQueryAPI } from '#lib/query/scheduling.ts';
	import { loadWorkspaceAccounts } from '#lib/api/performance-cache.ts';
	import type { components } from '#lib/api/types.js';
	import {
		publicationCalendarOccurrence,
		publicationTentativeOccurrence
	} from '#lib/publication-calendar.ts';
	import { draftDrag } from '#lib/calendar/draft-drag.svelte.ts';
	import {
		canDropDraft,
		defaultDraftTime,
		draftScheduleAt,
		DRAFT_DRAG_TYPE
	} from '#lib/calendar/draft-plan.ts';
	import { planDraft } from '#lib/calendar/plan-draft.ts';
	import { calendarReviewMarker, type CalendarReviewMarker } from '#lib/calendar/review-marker.ts';
	import CalendarDragOverlay from '#lib/calendar/calendar-drag-overlay.svelte';
	import { createCalendarTimeIndex } from '#lib/calendar/calendar-time-index.ts';
	import { accountCountLabel } from '#lib/calendar/account-count.ts';
	import {
		resolveWeekCalendarTarget,
		WeekCalendarDragController,
		type WeekCalendarTarget
	} from '#lib/calendar/calendar-drag.ts';
	import {
		isFutureSchedule,
		workspaceClock,
		workspaceDateKeyFromISO,
		workspaceScheduleFromISO,
		workspaceScheduleMoveToDate,
		workspaceScheduleToISO
	} from '#lib/components/compose/schedule-timezone.ts';
	import { publicationPreviewMedia } from '#lib/publication-preview.ts';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Popover from '@openpost/ui/components/popover';
	import * as Sheet from '@openpost/ui/components/sheet';
	import * as Tooltip from '@openpost/ui/components/tooltip';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { formatSocialAccountName } from '#lib/utils.ts';
	import { workspaceColor } from '#lib/workspace-color.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import {
		activityBucketForStatus,
		publicationInvalidationForWorkspace
	} from '#lib/publication-invalidation.ts';
	import { WorkspaceContextError, workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { cn } from '#lib/utils.ts';
	import { CalendarDate } from '@internationalized/date';

	type Publication = components['schemas']['PublicationResponse'];
	type Rendition = components['schemas']['RenditionResponse'];
	type CalendarView = 'month' | 'week';
	type CalendarStatus = 'all' | 'draft' | 'scheduled' | 'published';

	type CalendarDay = {
		date: Date;
		key: string;
		outsideMonth: boolean;
		today: boolean;
	};

	type AccountBadge = {
		id: string;
		platform: string;
		label: string;
		avatarUrl: string;
	};

	type CalendarItem = {
		id: string;
		key: string;
		href: string;
		title: string;
		status: string;
		occursAt: string;
		movable: boolean;
		/** A draft with an authored date. It is never queued or published from the Calendar. */
		tentative: boolean;
		workspaceId: string;
		workspaceName: string;
		accounts: AccountBadge[];
		platforms: string[];
		review: CalendarReviewMarker | null;
		publication?: Publication;
	};

	type WeekDragTarget = WeekCalendarTarget & {
		day: CalendarDay;
	};

	type WeekDragView = {
		item: CalendarItem;
		target: WeekCalendarTarget | null;
		targetLabel: string;
		width: number;
		height: number;
	};

	const WEEK_DRAG_OVERLAY_MIN_WIDTH = 180;
	const WEEK_DRAG_OVERLAY_MAX_WIDTH = 220;
	const WEEK_DRAG_OVERLAY_HEIGHT = 58;
	const WEEK_DRAG_TARGET_HEIGHT = 36;

	let currentMonth = $state(startOfMonth(workspaceTodayDate('UTC')));
	let viewMode = $state<CalendarView>('month');
	let selectedStatus = $state<CalendarStatus>('all');
	let selectedWorkspaceIds = $state<string[]>([]);
	let selectedPlatform = $state('all');
	let selectedAccountIds = $state<string[] | null>(null);
	let publications = $state<Publication[]>([]);
	let accountsByWorkspace = $state<Record<string, SocialAccount[]>>({});
	let loading = $state(true);
	let loadError = $state('');
	let errorMessage = $state('');
	let successMessage = $state('');
	let draggingKey = $state('');
	let dropTargetKey = $state('');
	let reschedulingKey = $state('');
	let rescheduleSequence = 0;
	let weekDragView = $state<WeekDragView | null>(null);
	/** Slot under a sidebar draft dragged over the week grid. */
	let draftWeekTarget = $state<WeekDragTarget | null>(null);
	let weekDragOverlayElement: HTMLDivElement | undefined = $state();
	let weekScrollElement: HTMLElement | undefined = $state();
	let weekBodyElement: HTMLElement | undefined = $state();
	let selectedCompactDateKey = $state('');
	let focusedCompactDateKey = $state('');
	let pendingCompactFocus = $state('');
	let selectedMonthDayKey = $state('');
	let monthDayOpen = $state(false);
	const monthChipLimit = 3;
	let calendarContent: HTMLElement | undefined = $state();
	let filtersTriggerElement = $state<HTMLElement | null>(null);
	let workspaceFilterTriggerElement = $state<HTMLElement | null>(null);
	let todayReveal = $state<{ scope: string; day: string } | null>(null);
	let activeRequest = 0;
	let dataRevision = 0;
	let completedLoadKey = $state('');
	let initializedCalendarWorkspace = '';
	let handledInvalidationRevision = 0;
	const weekDragController = new WeekCalendarDragController<CalendarItem, WeekDragTarget>({
		itemKey: (item) => item.key,
		resolveTarget: resolveWeekDragTarget,
		targetKey: (target) => (target ? `${target.day.key}|${target.minutes}` : ''),
		getOverlayElement: () => weekDragOverlayElement,
		getScrollElement: () => weekScrollElement,
		onActivate: ({ item, sourceBounds, target }) =>
			activateWeekDragView(item, sourceBounds, target),
		onTargetChange: updateWeekDragView,
		onDrop: (item, target) => void rescheduleItem(item, target.day.date, target.time),
		onFinish: clearWeekDragView,
		isSameTarget: sameWeekDragSlot
	});

	const workspaces = $derived(workspaceCtx.workspaces);
	const viewerWorkspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const viewerTimeZone = $derived(
		workspaceCtx.settingsWorkspaceID === viewerWorkspaceId
			? workspaceCtx.settings.timezone || 'UTC'
			: 'UTC'
	);
	const workspaceTodayKey = $derived(workspaceClock(viewerTimeZone).date.toString());
	const activeWorkspaceIds = $derived.by(() => {
		if (selectedWorkspaceIds.length > 0) return selectedWorkspaceIds;
		return workspaces.map((workspace) => workspace.id);
	});
	const days = $derived.by(() =>
		buildCalendarDays(currentMonth, workspaceCtx.weekStartsOn, workspaceTodayDate(viewerTimeZone))
	);
	const weekDays = $derived.by(() =>
		buildWeekDays(currentMonth, workspaceCtx.weekStartsOn, workspaceTodayDate(viewerTimeZone))
	);
	const displayDays = $derived(viewMode === 'week' ? weekDays : days);
	const visibleRange = $derived(calendarRequestRange(displayDays, viewerTimeZone));
	const loadKey = $derived(
		`${visibleRange.from}|${visibleRange.before}|${activeWorkspaceIds.join(',')}|${workspaces.map((w) => w.id).join(',')}|${viewerTimeZone}`
	);
	const initialLoading = $derived(loading && completedLoadKey !== loadKey);
	const weekdayLabels = $derived.by(() =>
		days.slice(0, 7).map((day) => formatWorkspaceDate(day.date, { weekday: 'short' }))
	);
	const visibleDayKeys = $derived(new SvelteSet(displayDays.map((day) => day.key)));
	const allItems = $derived.by((): CalendarItem[] =>
		publications
			.map(publicationToCalendarItem)
			.filter((item): item is CalendarItem => item !== null)
			.sort(
				(a, b) =>
					new Date(a.occursAt).getTime() - new Date(b.occursAt).getTime() ||
					a.title.localeCompare(b.title)
			)
	);
	const availablePlatforms = $derived.by(() => {
		const platforms = new SvelteSet<string>();
		for (const workspaceId of activeWorkspaceIds) {
			for (const account of accountsByWorkspace[workspaceId] ?? []) {
				if (account.platform) platforms.add(account.platform);
			}
		}
		for (const item of allItems) {
			for (const platform of item.platforms) platforms.add(platform);
		}
		return Array.from(platforms).sort((a, b) => platformLabel(a).localeCompare(platformLabel(b)));
	});
	const availableAccounts = $derived.by(() => {
		const accounts = new Map<string, AccountBadge>();
		for (const workspaceId of activeWorkspaceIds)
			for (const account of accountsByWorkspace[workspaceId] ?? [])
				accounts.set(account.id, accountBadge(account));
		for (const item of allItems)
			for (const account of item.accounts)
				if (!accounts.has(account.id)) accounts.set(account.id, account);
		return Array.from(accounts.values()).sort((a, b) => a.label.localeCompare(b.label));
	});
	function toggleAccount(id: string) {
		if (selectedAccountIds === null)
			selectedAccountIds = availableAccounts
				.map((account) => account.id)
				.filter((candidate) => candidate !== id);
		else if (selectedAccountIds.includes(id))
			selectedAccountIds = selectedAccountIds.filter((candidate) => candidate !== id);
		else selectedAccountIds = [...selectedAccountIds, id];
	}
	const selectedFilterAccounts = $derived(
		selectedAccountIds !== null
			? selectedAccountIds.flatMap((id) => {
					const account = availableAccounts.find((candidate) => candidate.id === id);
					return account ? [account] : [];
				})
			: []
	);
	const visibleItems = $derived.by(() =>
		allItems.filter((item) => {
			const scheduledDay = workspaceDateKeyFromISO(item.occursAt, viewerTimeZone);
			const inVisibleMonth = scheduledDay ? visibleDayKeys.has(scheduledDay) : false;
			const platformMatches =
				selectedPlatform === 'all' || item.platforms.includes(selectedPlatform);
			const statusMatches = selectedStatus === 'all' || item.status === selectedStatus;
			const accountMatches =
				selectedAccountIds === null ||
				item.accounts.some((account) => selectedAccountIds?.includes(account.id));
			return inVisibleMonth && platformMatches && statusMatches && accountMatches;
		})
	);

	const hasSelectedFilters = $derived(
		selectedStatus !== 'all' ||
			selectedAccountIds !== null ||
			selectedPlatform !== 'all' ||
			(selectedWorkspaceIds.length > 0 &&
				workspaces.some((workspace) => !selectedWorkspaceIds.includes(workspace.id)))
	);
	const filteredEmpty = $derived(
		!loading && !loadError && hasSelectedFilters && visibleItems.length === 0
	);

	function clearFilters() {
		selectedStatus = 'all';
		selectedPlatform = 'all';
		selectedAccountIds = null;
		selectedWorkspaceIds = [];
	}

	const itemsByDay = $derived.by(() => {
		const map = new SvelteMap<string, CalendarItem[]>();
		for (const item of visibleItems) {
			const key = workspaceDateKeyFromISO(item.occursAt, viewerTimeZone);
			if (!key) continue;
			const existing = map.get(key) ?? [];
			existing.push(item);
			map.set(key, existing);
		}
		return map;
	});
	// Tentative dates belong to the current workspace's editors. They have
	// no delivery time or account and stay out of post counts and filters.
	const canPlan = $derived(
		Boolean(
			workspaceCtx.currentWorkspace?.can_edit && activeWorkspaceIds.includes(viewerWorkspaceId)
		)
	);
	const collection = createCollection(() => (canPlan ? viewerWorkspaceId : ''));
	const sidebarDraftDroppable = $derived(
		canDropDraft(
			draftDrag.current,
			viewerWorkspaceId,
			activeWorkspaceIds,
			Boolean(workspaceCtx.currentWorkspace?.can_edit)
		)
	);
	$effect(() => {
		// Escape or a drop outside the Calendar ends the sidebar drag without a drop event here.
		if (draftDrag.current) return;
		draftWeekTarget = null;
		untrack(() => {
			if (!draggingKey) dropTargetKey = '';
		});
	});
	const plans = $derived(
		canPlan && selectedStatus === 'all' && selectedAccountIds === null && selectedPlatform === 'all'
			? collection.byDay
			: undefined
	);
	const calendarTimeIndex = $derived(createCalendarTimeIndex(itemsByDay, viewerTimeZone));
	const selectedMonthDay = $derived(
		displayDays.find((day) => day.key === selectedMonthDayKey) ?? null
	);
	const selectedMonthDayItems = $derived(
		selectedMonthDay ? (itemsByDay.get(selectedMonthDay.key) ?? []) : []
	);
	const selectedCompactDay = $derived(
		displayDays.find((day) => day.key === selectedCompactDateKey) ??
			displayDays.find((day) => day.today) ??
			displayDays.find((day) => !day.outsideMonth) ??
			displayDays[0]
	);
	const compactDayItems = $derived(itemsByDay.get(selectedCompactDay.key) ?? []);
	const compactTabStop = $derived(
		displayDays.some((day) => day.key === focusedCompactDateKey)
			? focusedCompactDateKey
			: selectedCompactDay.key
	);
	const activeFilterCount = $derived(
		Number(selectedAccountIds !== null) +
			Number(selectedStatus !== 'all') +
			Number(selectedPlatform !== 'all') +
			Number(selectedWorkspaceIds.length > 0 && selectedWorkspaceIds.length !== workspaces.length)
	);

	async function onCompactDateKeyDown(event: KeyboardEvent, day: CalendarDay) {
		const index = displayDays.findIndex((entry) => entry.key === day.key);
		const rowStart = Math.floor(index / 7) * 7;
		const targetIndexes = new Map([
			['ArrowLeft', index - 1],
			['ArrowRight', index + 1],
			['ArrowUp', index - 7],
			['ArrowDown', index + 7],
			['Home', rowStart],
			['End', rowStart + 6]
		]);
		const targetIndex = targetIndexes.get(event.key);
		if (targetIndex === undefined) return;
		event.preventDefault();
		const target = displayDays[targetIndex];
		if (!target) {
			const date = addDays(day.date, targetIndex - index);
			const key = dateKey(date);
			focusedCompactDateKey = key;
			pendingCompactFocus = key;
			currentMonth = viewMode === 'week' ? date : startOfMonth(date);
			return;
		}
		focusedCompactDateKey = target.key;
		await tick();
		calendarContent
			?.querySelector<HTMLButtonElement>(`[data-calendar-date="${target.key}"]`)
			?.focus();
	}
	$effect(() => {
		const key = pendingCompactFocus;
		if (!key || initialLoading || completedLoadKey !== loadKey) return;
		void tick().then(() => {
			if (pendingCompactFocus !== key || completedLoadKey !== loadKey || initialLoading) return;
			const active = document.activeElement;
			if (active === document.body || active?.hasAttribute('data-calendar-date')) {
				calendarContent?.querySelector<HTMLButtonElement>(`[data-calendar-date="${key}"]`)?.focus();
			}
			pendingCompactFocus = '';
		});
	});
	const weekHours = Array.from({ length: 24 }, (_, hour) => hour);
	const weekWorkdayStartHour = 8;

	function timeZoneCity(timeZone: string) {
		return (timeZone.split('/').pop() ?? timeZone).replaceAll('_', ' ');
	}

	/** Opens the week at the current hour, or at the start of the working day for other weeks. */
	function scrollWeekToWorkingHours(node: HTMLElement) {
		const currentHour = Math.floor(workspaceClock(viewerTimeZone).minutes / 60);
		const hour = weekDays.some((day) => day.today)
			? Math.max(0, currentHour - 1)
			: weekWorkdayStartHour;
		const gutter = node.querySelector<HTMLElement>('[data-week-time-gutter]');
		if (gutter) node.scrollTop = hour * gutter.offsetHeight;
	}
	const selectedWorkspaceLabel = $derived.by(() => {
		if (selectedWorkspaceIds.length === 0 || selectedWorkspaceIds.length === workspaces.length) {
			return m.common_all_workspaces();
		}
		if (selectedWorkspaceIds.length === 1) {
			return workspaceName(selectedWorkspaceIds[0]);
		}
		return m.calendar_workspace_count({ count: selectedWorkspaceIds.length });
	});

	$effect(() => {
		const workspaceKey = workspaceCtx.settingsReady ? `${viewerWorkspaceId}|${viewerTimeZone}` : '';
		if (workspaceKey && workspaceKey !== initializedCalendarWorkspace) {
			initializedCalendarWorkspace = workspaceKey;
			currentMonth = startOfMonth(workspaceTodayDate(viewerTimeZone));
		}
	});

	$effect(() => {
		if (selectedPlatform !== 'all' && !availablePlatforms.includes(selectedPlatform)) {
			selectedPlatform = 'all';
		}
	});

	$effect(() => {
		const validWorkspaceIds = new Set(workspaces.map((workspace) => workspace.id));
		if (selectedWorkspaceIds.some((workspaceId) => !validWorkspaceIds.has(workspaceId))) {
			selectedWorkspaceIds = selectedWorkspaceIds.filter((workspaceId) =>
				validWorkspaceIds.has(workspaceId)
			);
		}
	});

	$effect(() => {
		const key = loadKey;
		untrack(() => void loadCalendarData(key));
	});

	$effect(() => {
		const batch = ui.publicationInvalidations;
		if (batch.revision === 0 || batch.revision === handledInvalidationRevision) return;
		handledInvalidationRevision = batch.revision;
		untrack(() => {
			const range = visibleRange;
			const workspaceIds = activeWorkspaceIds;
			const shouldRefresh = workspaceIds.some((workspaceId) => {
				const invalidation = publicationInvalidationForWorkspace(batch, workspaceId);
				if (!invalidation?.scopes.includes('calendar')) return false;

				return (
					invalidation.dateKeys.length === 0 ||
					invalidation.dateKeys.some(
						(dateKey) => dateKey >= range.firstKey && dateKey <= range.lastKey
					)
				);
			});
			if (shouldRefresh) void loadCalendarData(loadKey, true);
		});
	});

	onDestroy(() => weekDragController.destroy());

	async function loadCalendarData(_key: string, force = false) {
		const request = ++activeRequest;
		loading = true;
		loadError = '';
		errorMessage = '';
		try {
			if (workspaceCtx.workspaces.length === 0 && !workspaceCtx.loading) {
				await workspaceCtx.initialize();
			}
			const workspaceIds =
				selectedWorkspaceIds.length > 0
					? selectedWorkspaceIds
					: workspaceCtx.workspaces.map((workspace) => workspace.id);
			if (workspaceIds.length === 0) {
				if (request !== activeRequest) return;
				publications = [];
				accountsByWorkspace = {};
				dataRevision += 1;
				completedLoadKey = _key;
				return;
			}

			const requestRange = visibleRange;
			const cachedPublicationGroups = workspaceIds.map((workspaceId) =>
				queryClient.getQueryData<Publication[]>(
					publicationQueryOptions(workspaceId, requestRange).queryKey
				)
			);
			const cachedAccountEntries = workspaceIds.map(
				(workspaceId) =>
					[
						workspaceId,
						queryClient.getQueryData<SocialAccount[]>(openPostQueryKeys.accounts(workspaceId))
					] as const
			);
			if (
				cachedPublicationGroups.every((group): group is Publication[] => group !== undefined) &&
				cachedAccountEntries.every(
					(entry): entry is readonly [string, SocialAccount[]] => entry[1] !== undefined
				)
			) {
				publications = cachedPublicationGroups.flat();
				accountsByWorkspace = Object.fromEntries(cachedAccountEntries);
				dataRevision += 1;
				completedLoadKey = _key;
			}
			const [publicationGroups, accountEntries] = await Promise.all([
				Promise.all(
					workspaceIds.map((workspaceId) => fetchPublications(workspaceId, requestRange, force))
				),
				Promise.all(workspaceIds.map((workspaceId) => fetchAccounts(workspaceId, force)))
			]);

			if (request !== activeRequest) return;
			publications = publicationGroups.flat();
			accountsByWorkspace = Object.fromEntries(accountEntries);
			dataRevision += 1;
			completedLoadKey = _key;
		} catch (error) {
			if (request !== activeRequest) return;
			loadError =
				error instanceof WorkspaceContextError
					? m.calendar_failed_load()
					: error instanceof Error
						? error.message
						: m.calendar_failed_load();
		} finally {
			if (request === activeRequest) {
				loading = false;
			}
		}
	}

	async function fetchPublications(
		workspaceId: string,
		range: { from: string; before: string },
		force = false
	) {
		const options = publicationQueryOptions(workspaceId, range);
		if (force) {
			await queryClient.invalidateQueries({
				queryKey: options.queryKey,
				exact: true,
				refetchType: 'none'
			});
		}
		return queryClient.query(options);
	}

	function publicationQueryOptions(workspaceId: string, range: { from: string; before: string }) {
		return schedulingPublicationsQueryOptions(schedulingQueryAPI, workspaceId, {
			calendarFrom: range.from,
			calendarBefore: range.before,
			limit: 200,
			allPages: true
		});
	}

	async function fetchAccounts(
		workspaceId: string,
		force = false
	): Promise<[string, SocialAccount[]]> {
		return [workspaceId, await loadWorkspaceAccounts(workspaceId, force)];
	}

	function publicationToCalendarItem(publication: Publication): CalendarItem | null {
		const tentativeAt = publicationTentativeOccurrence(publication);
		const occursAt = publicationCalendarOccurrence(publication) ?? tentativeAt;
		if (!occursAt) return null;
		const tentative = tentativeAt !== null;
		const renditions = publication.renditions ?? [];
		const accounts = accountsForRenditions(publication.workspace_id, renditions);
		const title =
			publication.title || firstLine(publication.source_text) || m.common_untitled_post();
		return {
			id: publication.id,
			key: `publication:${publication.id}`,
			href: `/publications/${encodeURIComponent(publication.id)}`,
			title,
			status: publication.status,
			occursAt,
			movable:
				publication.status === 'scheduled' ||
				(tentative && workspaceCanEdit(publication.workspace_id)),
			tentative,
			workspaceId: publication.workspace_id,
			workspaceName: workspaceName(publication.workspace_id),
			accounts,
			platforms: unique(accounts.map((account) => account.platform)),
			review: calendarReviewMarker(publication, workspaceRequiresReview(publication.workspace_id)),
			publication
		};
	}

	// Only the open workspace's settings are loaded; other workspaces show stored review states.
	function workspaceRequiresReview(workspaceId: string) {
		return (
			workspaceId === viewerWorkspaceId &&
			workspaceCtx.settingsWorkspaceID === workspaceId &&
			workspaceCtx.savedSettings.require_client_review
		);
	}

	function workspaceCanEdit(workspaceId: string) {
		return Boolean(workspaces.find((workspace) => workspace.id === workspaceId)?.can_edit);
	}

	function itemStatusLabel(item: CalendarItem) {
		if (item.tentative) return m.calendar_status_draft();
		return item.status === 'published'
			? m.calendar_status_published()
			: m.calendar_status_scheduled();
	}

	function itemCardLabel(item: CalendarItem) {
		return [
			m.calendar_publication_card({ title: item.title }),
			item.review?.prominent ? item.review.label : '',
			item.accounts.length > 0 ? accountCountLabel(item.accounts.length) : ''
		]
			.filter(Boolean)
			.join(' · ');
	}

	function accountsForRenditions(workspaceId: string, renditions: Rendition[]) {
		const byId = accountMap(workspaceId);
		return uniqueById(
			renditions.map((rendition) => {
				const account = byId.get(rendition.social_account_id);
				if (account) return accountBadge(account);
				return {
					id: rendition.social_account_id,
					platform: rendition.platform,
					label: platformLabel(rendition.platform),
					avatarUrl: ''
				};
			})
		);
	}

	function accountMap(workspaceId: string) {
		return new Map(
			(accountsByWorkspace[workspaceId] ?? []).map((account) => [account.id, account])
		);
	}

	function accountBadge(account: SocialAccount): AccountBadge {
		return {
			id: account.id,
			platform: account.platform,
			label:
				formatSocialAccountName(account.account_username, account.platform, account.alias) ||
				account.slug ||
				platformLabel(account.platform),
			avatarUrl: account.account_avatar_url ?? ''
		};
	}

	function accountMonogram(label: string) {
		const normalized = label.trim().replace(/^@+/, '');
		if (!normalized) return '?';
		const words = normalized.split(/\s+/).filter(Boolean);
		if (words.length > 1) {
			return `${words[0][0]}${words.at(-1)?.[0] ?? ''}`.toUpperCase();
		}
		return normalized.slice(0, 2).toUpperCase();
	}

	function toggleWorkspace(workspaceId: string) {
		if (selectedWorkspaceIds.length === 0) {
			selectedWorkspaceIds = workspaces
				.map((workspace) => workspace.id)
				.filter((candidate) => candidate !== workspaceId);
		} else if (selectedWorkspaceIds.includes(workspaceId)) {
			selectedWorkspaceIds = selectedWorkspaceIds.filter((candidate) => candidate !== workspaceId);
		} else {
			selectedWorkspaceIds = [...selectedWorkspaceIds, workspaceId];
		}
		if (selectedWorkspaceIds.length === 0 || selectedWorkspaceIds.length === workspaces.length) {
			selectedWorkspaceIds = [];
		}
	}

	function workspaceSelected(workspaceId: string) {
		return selectedWorkspaceIds.length === 0 || selectedWorkspaceIds.includes(workspaceId);
	}

	function changeMonth(delta: number) {
		monthDayOpen = false;
		currentMonth =
			viewMode === 'month'
				? startOfMonth(addMonths(currentMonth, delta))
				: addDays(currentMonth, delta * 7);
	}

	function changeView(nextView: CalendarView) {
		if (nextView === viewMode) return;
		weekDragController.cancel();
		monthDayOpen = false;
		if (nextView === 'week') {
			currentMonth = selectedCompactDay.date;
		} else {
			currentMonth = startOfMonth(currentMonth);
		}
		viewMode = nextView;
	}

	$effect(() => {
		const request = todayReveal;
		const content = calendarContent;
		if (!request || !content) return;
		if (request.scope !== loadKey) {
			todayReveal = null;
			return;
		}
		if (initialLoading) return;
		let cancelled = false;
		void tick().then(() => {
			if (cancelled || todayReveal !== request || request.scope !== loadKey) return;
			const targets = content.querySelectorAll<HTMLElement>(
				`[data-calendar-agenda-day="${request.day}"], [data-calendar-day="${request.day}"], [data-calendar-empty-day="${request.day}"]`
			);
			const target = Array.from(targets).find((element) => element.getClientRects().length > 0);
			if (target) target.scrollIntoView({ block: 'nearest', behavior: 'instant' });
			else content.scrollTo({ top: 0, behavior: 'instant' });
			todayReveal = null;
		});
		return () => {
			cancelled = true;
		};
	});

	function goToToday() {
		monthDayOpen = false;
		const today = workspaceTodayDate(viewerTimeZone);
		currentMonth = viewMode === 'month' ? startOfMonth(today) : today;
		selectedCompactDateKey = workspaceTodayKey;
		focusedCompactDateKey = workspaceTodayKey;
		todayReveal = { scope: loadKey, day: workspaceTodayKey };
	}

	function openItem(item: CalendarItem) {
		monthDayOpen = false;
		goto(resolveAppPath(item.href));
	}

	function openMonthDay(day: CalendarDay) {
		selectedMonthDayKey = day.key;
		monthDayOpen = true;
	}

	function handleMonthDayOpenChange(open: boolean) {
		monthDayOpen = open;
	}

	function createPostFromMonthDay() {
		if (!selectedMonthDay) return;
		monthDayOpen = false;
		createPostOnDate(selectedMonthDay.date);
	}

	function composeWorkspaceId() {
		if (selectedWorkspaceIds.length === 1) return selectedWorkspaceIds[0];
		return workspaceCtx.currentWorkspace?.id ?? activeWorkspaceIds[0] ?? '';
	}

	function createPostOnDate(date: Date, time = '') {
		if (isPastDate(date)) {
			errorMessage = m.calendar_past_date();
			return;
		}
		const params = new URLSearchParams({ date: dateKey(date) });
		if (time) params.set('time', time);
		const workspaceId = composeWorkspaceId();
		if (workspaceId) params.set('workspace_id', workspaceId);
		goto(resolve(`?${params.toString()}`));
	}

	function onDragStart(event: DragEvent, item: CalendarItem) {
		if (!item.movable) {
			event.preventDefault();
			return;
		}
		draggingKey = item.key;
		successMessage = '';
		errorMessage = '';
		event.dataTransfer?.setData('text/plain', item.key);
		if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
	}

	function onDragEnd() {
		draggingKey = '';
		dropTargetKey = '';
	}

	function onDragOver(event: DragEvent, day: CalendarDay) {
		if (
			(!draggingKey &&
				(!sidebarDraftDroppable || !event.dataTransfer?.types.includes(DRAFT_DRAG_TYPE))) ||
			reschedulingKey ||
			isPastDay(day)
		)
			return;
		event.preventDefault();
		dropTargetKey = day.key;
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
	}

	function onDragLeave(day: CalendarDay) {
		if (dropTargetKey === day.key) dropTargetKey = '';
	}

	async function onDrop(event: DragEvent, day: CalendarDay) {
		event.preventDefault();
		if (!draggingKey) {
			if (
				!draftDrag.current ||
				event.dataTransfer?.getData(DRAFT_DRAG_TYPE) !== draftDrag.current.id
			)
				return;
			dropTargetKey = '';
			await planSidebarDraft(day, '');
			return;
		}
		const key = event.dataTransfer?.getData('text/plain') || draggingKey;
		const item = allItems.find((candidate) => candidate.key === key);
		draggingKey = '';
		dropTargetKey = '';
		if (isPastDay(day)) {
			errorMessage = m.calendar_past_date();
			return;
		}
		if (!item?.movable || workspaceDateKeyFromISO(item.occursAt, viewerTimeZone) === day.key)
			return;
		await rescheduleItem(item, day.date);
	}

	function onWeekDraftDragOver(event: DragEvent) {
		if (
			draggingKey ||
			reschedulingKey ||
			!sidebarDraftDroppable ||
			!event.dataTransfer?.types.includes(DRAFT_DRAG_TYPE)
		)
			return;
		const target = resolveWeekDragTarget({ x: event.clientX, y: event.clientY });
		if (!target) {
			draftWeekTarget = null;
			return;
		}
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
		if (draftWeekTarget?.day.key !== target.day.key || draftWeekTarget.minutes !== target.minutes)
			draftWeekTarget = target;
	}

	function onWeekDraftDragLeave(event: DragEvent) {
		const area = event.currentTarget;
		if (
			area instanceof Node &&
			event.relatedTarget instanceof Node &&
			area.contains(event.relatedTarget)
		)
			return;
		draftWeekTarget = null;
	}

	function onWeekDraftDrop(event: DragEvent) {
		if (
			draggingKey ||
			!draftDrag.current ||
			event.dataTransfer?.getData(DRAFT_DRAG_TYPE) !== draftDrag.current.id
		)
			return;
		event.preventDefault();
		const target = resolveWeekDragTarget({ x: event.clientX, y: event.clientY }) ?? draftWeekTarget;
		draftWeekTarget = null;
		if (target) void planSidebarDraft(target.day, target.time);
		else draftDrag.current = null;
	}

	/** Gives a sidebar draft a tentative date. Its status never changes here. */
	async function planSidebarDraft(day: CalendarDay, targetTime: string) {
		const draft = draftDrag.current;
		draftDrag.current = null;
		if (
			!draft ||
			!canDropDraft(
				draft,
				viewerWorkspaceId,
				activeWorkspaceIds,
				Boolean(workspaceCtx.currentWorkspace?.can_edit)
			)
		)
			return;
		if (isPastDay(day)) {
			errorMessage = m.calendar_past_date();
			return;
		}
		const clock = workspaceClock(viewerTimeZone);
		const currentTime = draft.scheduledAt
			? (workspaceScheduleFromISO(draft.scheduledAt, viewerTimeZone)?.time ?? '')
			: '';
		const time =
			targetTime || defaultDraftTime(day.key, clock.date.toString(), clock.minutes, currentTime);
		const resolved = draftScheduleAt(calendarDate(day.date), time, viewerTimeZone);
		if ('error' in resolved) {
			errorMessage =
				resolved.error === 'nonexistent'
					? m.compose_invalid_timezone_time()
					: m.calendar_past_date();
			return;
		}
		const { scheduledAt } = resolved;
		const sequence = ++rescheduleSequence;
		const startLoadKey = loadKey;
		reschedulingKey = `publication:${draft.id}`;
		errorMessage = '';
		successMessage = '';
		try {
			const planned = await planDraft(draft, scheduledAt, viewerTimeZone);
			if (!planned || sequence !== rescheduleSequence) return;
			if (startLoadKey === loadKey && activeWorkspaceIds.includes(planned.workspace_id)) {
				publications = [
					...publications.filter((publication) => publication.id !== planned.id),
					planned
				];
				dataRevision += 1;
			}
			successMessage = m.calendar_draft_planned({
				title: draft.title,
				date: formatLongDateTime(scheduledAt)
			});
		} catch (error) {
			if (sequence === rescheduleSequence)
				errorMessage = error instanceof Error ? error.message : m.calendar_plan_draft_failed();
		} finally {
			if (sequence === rescheduleSequence) reschedulingKey = '';
		}
	}

	function snappedTime(event: MouseEvent, hour: number) {
		const target = event.currentTarget;
		if (!(target instanceof HTMLElement)) return `${String(hour).padStart(2, '0')}:00`;
		const bounds = target.getBoundingClientRect();
		const quarter = Math.max(
			0,
			Math.min(3, Math.floor(((event.clientY - bounds.top) / bounds.height) * 4))
		);

		return `${String(hour).padStart(2, '0')}:${String(quarter * 15).padStart(2, '0')}`;
	}

	function onWeekPointerDown(event: PointerEvent, item: CalendarItem) {
		weekDragController.pointerDown(event, item, item.movable && !reschedulingKey);
	}

	function onWeekPointerMove(event: PointerEvent) {
		weekDragController.pointerMove(event);
	}

	function onWeekPointerUp(event: PointerEvent) {
		weekDragController.pointerUp(event);
	}

	function onWeekPointerCancel(event: PointerEvent) {
		weekDragController.pointerCancel(event);
	}

	function onWeekPointerCaptureLost(event: PointerEvent) {
		weekDragController.pointerCaptureLost(event);
	}

	function onWeekItemKeyDown(event: KeyboardEvent) {
		weekDragController.keyDown(event);
	}

	function onWeekItemClick(event: MouseEvent, item: CalendarItem) {
		if (weekDragController.consumeClick(item)) {
			event.preventDefault();
			return;
		}
		openItem(item);
	}

	function resolveWeekDragTarget(pointer: { x: number; y: number }): WeekDragTarget | null {
		if (!weekBodyElement) return null;
		const gutter = weekBodyElement.querySelector<HTMLElement>('[data-week-time-gutter]');
		if (!gutter) return null;
		const gridBounds = weekBodyElement.getBoundingClientRect();
		const resolved = resolveWeekCalendarTarget(pointer, {
			grid: {
				left: gridBounds.left,
				top: gridBounds.top,
				width: gridBounds.width,
				height: gridBounds.height
			},
			gutterWidth: gutter.getBoundingClientRect().width,
			hourHeight: gridBounds.height / weekHours.length,
			targetHeight: WEEK_DRAG_TARGET_HEIGHT
		});
		const day = resolved ? weekDays[resolved.dayIndex] : undefined;
		return resolved && day && !isPastDay(day) ? { ...resolved, day } : null;
	}

	function activateWeekDragView(
		item: CalendarItem,
		sourceBounds: { width: number },
		target: WeekDragTarget | null
	) {
		draggingKey = item.key;
		successMessage = '';
		errorMessage = '';
		weekDragView = {
			item,
			target,
			targetLabel: target
				? formatWeekDragTarget(target.day, target.time)
				: formatWeekDragSource(item),
			width: Math.min(
				WEEK_DRAG_OVERLAY_MAX_WIDTH,
				Math.max(WEEK_DRAG_OVERLAY_MIN_WIDTH, sourceBounds.width)
			),
			height: WEEK_DRAG_OVERLAY_HEIGHT
		};
	}

	function updateWeekDragView(item: CalendarItem, target: WeekDragTarget | null) {
		if (!weekDragView) return;
		weekDragView = {
			...weekDragView,
			item,
			target,
			targetLabel: target
				? formatWeekDragTarget(target.day, target.time)
				: formatWeekDragSource(item)
		};
	}

	function clearWeekDragView() {
		weekDragView = null;
		weekDragOverlayElement = undefined;
		draggingKey = '';
	}

	function sameWeekDragSlot(item: CalendarItem, target: WeekDragTarget) {
		const parts = timeParts(item.occursAt);

		return (
			workspaceDateKeyFromISO(item.occursAt, viewerTimeZone) === target.day.key &&
			parts.hour * 60 + parts.minute === target.minutes
		);
	}

	function formatWeekDragSource(item: CalendarItem) {
		const day = weekDays.find(
			(candidate) => candidate.key === workspaceDateKeyFromISO(item.occursAt, viewerTimeZone)
		);
		return day
			? `${formatWorkspaceDate(day.date, { weekday: 'short' })} ${formatTime(item.occursAt)}`
			: formatTime(item.occursAt);
	}

	function formatWeekDragTarget(day: CalendarDay, time: string) {
		const scheduledAt = workspaceScheduleToISO(calendarDate(day.date), time, viewerTimeZone);
		const formattedTime = scheduledAt ? formatTime(scheduledAt) : time;
		return `${formatWorkspaceDate(day.date, { weekday: 'short' })} ${formattedTime}`;
	}
	async function rescheduleItem(item: CalendarItem, targetDate: Date, targetTime = '') {
		if (isPastDate(targetDate)) {
			errorMessage = m.calendar_past_date();
			return;
		}
		const nextScheduledAt = targetTime
			? workspaceScheduleToISO(calendarDate(targetDate), targetTime, viewerTimeZone)
			: workspaceScheduleMoveToDate(item.occursAt, calendarDate(targetDate), viewerTimeZone);
		if (!nextScheduledAt) {
			errorMessage = m.calendar_reschedule_failed();
			return;
		}
		if (!isFutureSchedule(nextScheduledAt)) {
			errorMessage = m.calendar_past_date();
			return;
		}
		const previousPublications = publications;
		const view = {
			session: captureQueryMutationSession(),
			sequence: ++rescheduleSequence,
			loadKey,
			dataRevision,
			itemKey: item.key,
			workspaceID: item.workspaceId
		} satisfies CalendarMutationView;
		reschedulingKey = item.key;
		errorMessage = '';
		successMessage = '';

		publications = publications.map((publication) =>
			publication.id === item.id ? { ...publication, scheduled_at: nextScheduledAt } : publication
		);

		try {
			if (item.publication) {
				const publication = item.publication;
				const { data, error, response } = await client.PUT('/publications/{id}', {
					params: { path: { id: item.id } },
					body: {
						expected_revision: publication.revision,
						title: publication.title,
						content_profile: publication.content_profile,
						source_text: publication.source_text,
						source_url: publication.source_url ?? '',
						goal: publication.goal ?? '',
						audience: publication.audience ?? '',
						metadata: publication.metadata ?? {},
						scheduled_at: nextScheduledAt
					}
				});
				if (!settleQueryMutationSession(view.session, response)) return;
				if (error) throw new Error(error.detail || m.calendar_reschedule_failed());
				const reconciled = await reconcileQueryMutation(queryClient, view.session, {
					reconcile: () => {
						if (data) seedPublicationDetail(queryClient, data, view.workspaceID);
					},
					invalidate: [
						{
							queryKey: openPostQueryKeys.publications.list(view.workspaceID),
							refetchType: item.tentative ? 'active' : 'none'
						}
					]
				});
				if (!reconciled || !calendarMutationViewIsCurrent(view)) return;
				if (data) {
					publications = publications.map((current) => (current.id === data.id ? data : current));
				}
			}
			if (!calendarMutationViewIsCurrent(view)) return;
			publications = publications.map((publication) =>
				publication.id === item.id ? { ...publication, scheduled_at: nextScheduledAt } : publication
			);
			dataRevision += 1;
			successMessage = (item.tentative ? m.calendar_draft_planned : m.calendar_rescheduled)({
				title: item.title,
				date: formatLongDateTime(nextScheduledAt)
			});
			const previousDateKey = workspaceDateKeyFromISO(item.occursAt, viewerTimeZone);
			const nextDateKey = workspaceDateKeyFromISO(nextScheduledAt, viewerTimeZone);
			ui.triggerRefresh({
				workspaceId: item.workspaceId,
				scopes: item.tentative ? ['drafts', 'calendar'] : ['activity', 'calendar'],
				dateKeys: [previousDateKey, nextDateKey].filter((value): value is string => Boolean(value)),
				activities: item.tentative ? [] : [activityBucketForStatus(item.status, item.occursAt)]
			});
		} catch (error) {
			if (calendarMutationViewIsCurrent(view)) {
				publications = previousPublications;
				errorMessage = error instanceof Error ? error.message : m.calendar_reschedule_failed();
			}
		} finally {
			if (view.sequence === rescheduleSequence) reschedulingKey = '';
		}
	}

	interface CalendarMutationView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly loadKey: string;
		readonly dataRevision: number;
		readonly itemKey: string;
		readonly workspaceID: string;
	}

	function calendarMutationViewIsCurrent(view: CalendarMutationView) {
		return (
			view.sequence === rescheduleSequence &&
			view.loadKey === loadKey &&
			view.dataRevision === dataRevision &&
			view.itemKey === reschedulingKey &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	function startOfMonth(date: Date) {
		return new Date(date.getFullYear(), date.getMonth(), 1);
	}

	function addMonths(date: Date, count: number) {
		return new Date(date.getFullYear(), date.getMonth() + count, 1);
	}

	function addDays(date: Date, count: number) {
		return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count, 12);
	}

	function buildCalendarDays(month: Date, weekStart: number, todayDate: Date) {
		const first = startOfWeek(startOfMonth(month), weekStart);
		const todayKey = dateKey(todayDate);
		const monthValue = month.getMonth();
		return Array.from({ length: 42 }, (_, index): CalendarDay => {
			const date = new SvelteDate(first);
			date.setDate(first.getDate() + index);
			return {
				date,
				key: dateKey(date),
				outsideMonth: date.getMonth() !== monthValue,
				today: dateKey(date) === todayKey
			};
		});
	}

	function buildWeekDays(date: Date, weekStart: number, todayDate: Date) {
		const first = startOfWeek(date, weekStart);
		const todayKey = dateKey(todayDate);
		return Array.from({ length: 7 }, (_, index): CalendarDay => {
			const value = addDays(first, index);
			return {
				date: value,
				key: dateKey(value),
				outsideMonth: false,
				today: dateKey(value) === todayKey
			};
		});
	}

	function startOfWeek(date: Date, weekStart: number) {
		const out = new SvelteDate(date);
		out.setHours(0, 0, 0, 0);
		const diff = (out.getDay() - weekStart + 7) % 7;
		out.setDate(out.getDate() - diff);
		return out;
	}

	function dateKey(date: Date) {
		const year = date.getFullYear();
		const month = String(date.getMonth() + 1).padStart(2, '0');
		const day = String(date.getDate()).padStart(2, '0');
		return `${year}-${month}-${day}`;
	}

	function isPastDate(date: Date) {
		return dateKey(date) < workspaceTodayKey;
	}

	function isPastDay(day: CalendarDay) {
		return day.key < workspaceTodayKey;
	}

	function monthKey(date: Date) {
		return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
	}

	function calendarDate(date: Date) {
		return new CalendarDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
	}

	function calendarRequestRange(calendarDays: CalendarDay[], timeZone: string) {
		const first = calendarDays[0]?.date ?? currentMonth;
		const last = calendarDays[calendarDays.length - 1]?.date ?? currentMonth;
		const beforeDate = addDays(last, 1);
		return {
			from: workspaceScheduleToISO(calendarDate(first), '00:00', timeZone) ?? first.toISOString(),
			before:
				workspaceScheduleToISO(calendarDate(beforeDate), '00:00', timeZone) ??
				beforeDate.toISOString(),
			firstKey: dateKey(first),
			lastKey: dateKey(last)
		};
	}

	function workspaceTodayDate(timeZone: string, instant = new Date()) {
		const date = workspaceClock(timeZone, instant).date;
		return new Date(date.year, date.month - 1, date.day, 12);
	}

	function formatWorkspaceDate(date: Date, options: Intl.DateTimeFormatOptions): string {
		return calendarDate(date)
			.toDate(viewerTimeZone)
			.toLocaleDateString(getLocaleTag(), { ...options, timeZone: viewerTimeZone });
	}

	function firstLine(text: string) {
		return text.trim().split(/\n+/)[0]?.trim() ?? '';
	}

	function unique(values: string[]) {
		return Array.from(new Set(values.filter(Boolean)));
	}

	function uniqueById(accounts: AccountBadge[]) {
		const seen = new SvelteSet<string>();
		return accounts.filter((account) => {
			if (!account.id || seen.has(account.id)) return false;
			seen.add(account.id);
			return true;
		});
	}

	function workspaceName(workspaceId: string) {
		return (
			workspaces.find((workspace) => workspace.id === workspaceId)?.name ??
			m.calendar_unknown_workspace()
		);
	}

	function workspaceDotStyle(workspaceId: string) {
		const workspace = workspaces.find((candidate) => candidate.id === workspaceId);
		return `background-color: ${workspace ? workspaceColor(workspace) : 'var(--action-focal)'};`;
	}

	function platformLabel(platform: string) {
		const labels = new Map([
			['x', 'X'],
			['twitter', 'X'],
			['mastodon', 'Mastodon'],
			['bluesky', 'Bluesky'],
			['devnull', 'dev/null'],
			['linkedin', 'LinkedIn'],
			['threads', 'Threads'],
			['facebook', 'Facebook'],
			['instagram', 'Instagram'],
			['tiktok', 'TikTok'],
			['youtube', 'YouTube']
		]);
		return labels.get(platform) ?? platform;
	}

	function formatMonth(date: Date) {
		return formatWorkspaceDate(date, { month: 'long', year: 'numeric' });
	}

	function formatCalendarTitle() {
		if (viewMode === 'month') return formatMonth(currentMonth);
		return new Intl.DateTimeFormat(getLocaleTag(), {
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			timeZone: viewerTimeZone
		}).formatRange(weekDays[0].date, weekDays[6].date);
	}

	function statusFilterLabel() {
		switch (selectedStatus) {
			case 'draft':
				return m.common_drafts();
			case 'scheduled':
				return m.calendar_status_scheduled();
			case 'published':
				return m.calendar_status_published();
			default:
				return m.common_all_posts();
		}
	}

	function formatTime(value: string) {
		return formatClockTime(value, viewerTimeZone);
	}

	function timeParts(value: string) {
		return calendarTimeIndex.timeParts(value);
	}

	function itemsForHour(day: CalendarDay, hour: number) {
		return calendarTimeIndex.itemsForHour(day.key, hour);
	}

	function formatAgendaDate(value: Date) {
		return formatWorkspaceDate(value, {
			weekday: 'long',
			month: 'short',
			day: 'numeric'
		});
	}

	function formatLongDateTime(value: string) {
		return new Date(value).toLocaleString(getLocaleTag(), {
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
			timeZone: viewerTimeZone
		});
	}

	function formatDayPostCount(count: number) {
		return count === 1
			? m.activity_thread_post_one({ count })
			: m.calendar_day_posts_summary({ count });
	}

	function itemTone(item: CalendarItem) {
		if (item.tentative) {
			return 'border-dashed border-muted-foreground/50 bg-background text-muted-foreground hover:bg-accent';
		}
		if (item.status === 'published') {
			return 'border-success/25 bg-success/10 text-success-foreground hover:bg-success/20';
		}
		return 'border-primary/25 bg-primary/[0.07] text-foreground hover:bg-primary/[0.14]';
	}
</script>

{#snippet tentative(key: string, compact = false)}
	{@const notes = plans?.get(key) ?? []}
	{#each compact ? notes.slice(0, 1) : notes as note (note.id)}
		{@const label = collection.title(note)}
		<a
			href={resolveAppPath('/ideate#scratch-' + encodeURIComponent(note.id))}
			class={cn(
				'flex min-w-0 items-center gap-1.5 rounded-md border border-dashed border-muted-foreground/50 text-start text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring',
				compact ? 'h-6 px-1.5 text-xs' : 'my-2 min-h-11 px-3 py-2 text-sm'
			)}
			aria-label={m.scratchpad_planned_label({ title: label })}
			title={m.scratchpad_planned_label({ title: label })}
		>
			<ThemeIcon role="edit" class="size-3 shrink-0" />
			{#if !compact}<span class="text-xs">{m.scratchpad_tentative()}</span>{/if}
			<span class="truncate" dir="auto">{label}</span>
			{#if compact && notes.length > 1}<span class="ms-auto shrink-0">+{notes.length - 1}</span
				>{/if}
		</a>
	{/each}
{/snippet}

<svelte:head>
	<title>{m.common_posts()} · {m.common_calendar()} · {appBranding.profile.display_name}</title>
</svelte:head>

<div
	class="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
	style="container-type: inline-size;"
>
	{#snippet tinyAccountAvatar(account: AccountBadge)}
		{@const monogram = accountMonogram(account.label)}
		<span
			class="relative flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-xs font-semibold text-muted-foreground ring-1 ring-background"
			aria-hidden="true"
		>
			<span>{monogram}</span>
			{#if account.avatarUrl}
				<img
					src={account.avatarUrl}
					alt=""
					loading="lazy"
					referrerpolicy="no-referrer"
					class="absolute inset-0 size-full object-cover"
					onerror={(event) => {
						const image = event.currentTarget;
						if (image instanceof HTMLImageElement) image.style.display = 'none';
					}}
				/>
			{/if}
		</span>
	{/snippet}
	{#snippet chipStatus(item: CalendarItem)}
		<span
			class={cn(
				'ms-auto flex shrink-0 items-center gap-1 empty:hidden',
				item.platforms.length > 0 && 'hidden @min-[6rem]/chip:flex'
			)}
		>
			{#if item.status === 'published'}
				<span class="inline-flex items-center">
					<ThemeIcon role="lock" class="size-3" />
				</span>
				<span class="sr-only">{m.calendar_status_published()}</span>
			{:else if item.tentative}
				<ThemeIcon role="edit" class="size-3" />
				<span class="sr-only">{m.calendar_status_draft()}</span>
			{:else}
				<span class="sr-only">{m.calendar_status_scheduled()}</span>
			{/if}
			{#if item.review?.prominent}
				<ProtectedIcon icon="pending" class="size-3" />
			{/if}
			{#if reschedulingKey === item.key}
				<ProtectedIcon icon="loading" class="size-3 animate-spin motion-reduce:animate-none" />
			{/if}
		</span>
	{/snippet}
	<PageContainer
		contentLayout="fill"
		headerActionLayout="inline"
		themeIconRole="publications"
		title={m.common_posts()}
	>
		{#snippet navigation()}
			<div class="space-y-3">
				<div class="flex w-full flex-wrap items-center gap-2">
					<PublicationViewSwitch view="calendar" />
					<div class="ms-auto flex flex-wrap items-center justify-end gap-1">
						{#if canPlan && workspaceCtx.settingsReady}
							{#key viewerWorkspaceId}<Undated
									{collection}
									workspaceId={viewerWorkspaceId}
									today={workspaceTodayKey}
									timeZone={viewerTimeZone}
									selectedDate={selectedCompactDateKey}
								/>{/key}
						{/if}
						<Popover.Root>
							<Popover.Trigger>
								{#snippet child({ props })}
									<Button
										{...props}
										bind:ref={filtersTriggerElement}
										variant="outline"
										size="sm"
										class="gap-1.5"
									>
										<ThemeIcon role="filter" class="size-4" />
										{m.common_filters()}
										{#if activeFilterCount}<span class="rounded-sm bg-muted px-1.5 text-xs"
												>{activeFilterCount}</span
											>{/if}
									</Button>
								{/snippet}
							</Popover.Trigger>
							<Popover.Content
								align="end"
								class="w-72 space-y-2.5"
								data-calendar-filters
								onOpenAutoFocus={(event) => {
									// Keep a choice made while the popover's opening animation finishes.
									event.preventDefault();
									if (document.activeElement === filtersTriggerElement)
										// The workspace filter only renders for multi-workspace users.
										(workspaceFilterTriggerElement?.isConnected
											? workspaceFilterTriggerElement
											: document.querySelector<HTMLElement>('[data-calendar-filters] button')
										)?.focus();
								}}
							>
								{#if workspaces.length > 1}
									<div class="space-y-1">
										<p class="text-xs font-medium text-muted-foreground">
											{m.common_workspaces()}
										</p>
										<DropdownMenu.Root>
											<DropdownMenu.Trigger>
												{#snippet child({ props })}
													<Button
														{...props}
														bind:ref={workspaceFilterTriggerElement}
														variant="outline"
														class="w-full justify-between"
													>
														<span class="truncate">{selectedWorkspaceLabel}</span>
													</Button>
												{/snippet}
											</DropdownMenu.Trigger>
											<DropdownMenu.Content class="w-64" align="end">
												<DropdownMenu.Label>{m.common_workspaces()}</DropdownMenu.Label>
												<DropdownMenu.CheckboxItem
													checked={selectedWorkspaceIds.length === 0}
													onCheckedChange={() => (selectedWorkspaceIds = [])}
													class="gap-2"
												>
													<span>{m.common_all_workspaces()}</span>
												</DropdownMenu.CheckboxItem>
												<DropdownMenu.Separator />
												{#each workspaces as workspace (workspace.id)}
													<DropdownMenu.CheckboxItem
														checked={workspaceSelected(workspace.id)}
														onCheckedChange={() => toggleWorkspace(workspace.id)}
														class="gap-2"
													>
														<span
															class="h-2 w-2 rounded-full"
															data-menu-leading
															style={workspaceDotStyle(workspace.id)}
														></span>
														<span class="truncate">{workspace.name}</span>
													</DropdownMenu.CheckboxItem>
												{/each}
											</DropdownMenu.Content>
										</DropdownMenu.Root>
									</div>
								{/if}

								<div class="space-y-1">
									<p class="text-xs font-medium text-muted-foreground">
										{m.calendar_platform_filter()}
									</p>
									<DropdownMenu.Root>
										<DropdownMenu.Trigger>
											{#snippet child({ props })}
												<Button {...props} variant="outline" class="w-full justify-between">
													<span class="truncate">
														{selectedPlatform === 'all'
															? m.common_all_networks()
															: platformLabel(selectedPlatform)}
													</span>
												</Button>
											{/snippet}
										</DropdownMenu.Trigger>
										<DropdownMenu.Content class="w-52" align="end">
											<DropdownMenu.Label>{m.calendar_platform_filter()}</DropdownMenu.Label>
											<DropdownMenu.RadioGroup bind:value={selectedPlatform}>
												<DropdownMenu.RadioItem value="all" class="gap-2">
													<span>{m.common_all_networks()}</span>
												</DropdownMenu.RadioItem>
												{#each availablePlatforms as platform (platform)}
													<DropdownMenu.RadioItem value={platform} class="gap-2">
														<PlatformIcon {platform} class="size-4" />
														<span>{platformLabel(platform)}</span>
													</DropdownMenu.RadioItem>
												{/each}
											</DropdownMenu.RadioGroup>
										</DropdownMenu.Content>
									</DropdownMenu.Root>
								</div>

								<div class="space-y-1">
									<p class="text-xs font-medium text-muted-foreground">
										{m.common_status()}
									</p>
									<DropdownMenu.Root>
										<DropdownMenu.Trigger>
											{#snippet child({ props })}
												<Button {...props} variant="outline" class="w-full justify-between">
													<span class="truncate">{statusFilterLabel()}</span>
												</Button>
											{/snippet}
										</DropdownMenu.Trigger>
										<DropdownMenu.Content class="w-48" align="end">
											<DropdownMenu.Label>{m.common_status()}</DropdownMenu.Label>
											<DropdownMenu.RadioGroup bind:value={selectedStatus}>
												<DropdownMenu.RadioItem value="all">
													{m.common_all_posts()}
												</DropdownMenu.RadioItem>
												<DropdownMenu.RadioItem value="draft"
													>{m.common_drafts()}</DropdownMenu.RadioItem
												>
												<DropdownMenu.RadioItem value="scheduled">
													{m.calendar_status_scheduled()}
												</DropdownMenu.RadioItem>
												<DropdownMenu.RadioItem value="published">
													{m.calendar_status_published()}
												</DropdownMenu.RadioItem>
											</DropdownMenu.RadioGroup>
										</DropdownMenu.Content>
									</DropdownMenu.Root>
								</div>

								<div class="space-y-1">
									<p class="text-xs font-medium text-muted-foreground">
										{m.common_accounts()}
									</p>
									<DropdownMenu.Root>
										<DropdownMenu.Trigger>
											{#snippet child({ props })}<Button
													{...props}
													variant="outline"
													class="w-full justify-between"
													><span class="flex min-w-0 items-center gap-2"
														>{#if selectedAccountIds === null}
															<span class="truncate">{m.common_all_accounts()}</span>
														{:else}
															<span
																class="flex shrink-0 items-center -space-x-1"
																aria-hidden="true"
															>
																{#each selectedFilterAccounts.slice(0, 3) as account (account.id)}
																	{@render tinyAccountAvatar(account)}
																{/each}
															</span>
															<span class="truncate"
																>{`${m.common_accounts()} (${selectedAccountIds?.length ?? 0})`}</span
															>
														{/if}</span
													></Button
												>{/snippet}
										</DropdownMenu.Trigger>
										<DropdownMenu.Content class="w-64" align="end">
											<DropdownMenu.Label>{m.common_accounts()}</DropdownMenu.Label>
											<DropdownMenu.CheckboxItem
												checked={selectedAccountIds === null}
												onCheckedChange={() => (selectedAccountIds = null)}
												class="gap-2"
											>
												<span>{m.common_all_accounts()}</span>
											</DropdownMenu.CheckboxItem>
											<DropdownMenu.Separator />
											{#each availableAccounts as account (account.id)}
												<DropdownMenu.CheckboxItem
													checked={selectedAccountIds === null ||
														selectedAccountIds.includes(account.id)}
													onCheckedChange={() => toggleAccount(account.id)}
													class="min-h-11 gap-2"
												>
													<SocialAccountAvatar
														name={account.label}
														platform={account.platform}
														avatarUrl={account.avatarUrl}
														size="sm"
													/><span class="truncate">{account.label}</span>
												</DropdownMenu.CheckboxItem>
											{/each}
										</DropdownMenu.Content>
									</DropdownMenu.Root>
								</div>
								{#if hasSelectedFilters}
									<Button variant="ghost" size="sm" class="w-full" onclick={clearFilters}
										>{m.common_clear_filters()}</Button
									>
								{/if}
							</Popover.Content>
						</Popover.Root>
						{#if workspaceCtx.currentWorkspace?.role === 'admin'}
							<Button
								variant="ghost"
								size="sm"
								class="hidden gap-1.5 sm:inline-flex"
								href={resolve('settings') + '?tab=schedule#posting-schedule'}
							>
								<ThemeIcon role="calendar" class="size-4" />{m.settings_posting_schedule()}
							</Button>
						{/if}
						<Button
							variant="ghost"
							size="icon-sm"
							class="hidden sm:inline-flex"
							aria-label={m.common_refresh()}
							disabled={loading || Boolean(reschedulingKey)}
							onclick={() => loadCalendarData(loadKey, true)}
						>
							<ThemeIcon
								role="refresh"
								class={cn('size-4', loading && 'animate-spin motion-reduce:animate-none')}
							/>
						</Button>
					</div>
				</div>
				{#if hasSelectedFilters}
					<div
						class="flex flex-wrap items-center gap-1.5"
						role="group"
						aria-label={m.common_filters()}
					>
						{#if selectedStatus !== 'all'}
							<button
								type="button"
								class="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-muted/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:h-11"
								onclick={() => (selectedStatus = 'all')}
								aria-label={`${m.common_remove()}: ${statusFilterLabel()}`}
							>
								<span>{statusFilterLabel()}</span>
								<ThemeIcon role="close" class="size-3 text-muted-foreground" />
							</button>
						{/if}
						{#if selectedPlatform !== 'all'}
							<button
								type="button"
								class="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-muted/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:h-11"
								onclick={() => (selectedPlatform = 'all')}
								aria-label={`${m.common_remove()}: ${platformLabel(selectedPlatform)}`}
							>
								<PlatformIcon platform={selectedPlatform} class="size-3.5" />
								<span>{platformLabel(selectedPlatform)}</span>
								<ThemeIcon role="close" class="size-3 text-muted-foreground" />
							</button>
						{/if}
						{#if selectedAccountIds !== null}
							<button
								type="button"
								class="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-muted/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:h-11"
								onclick={() => (selectedAccountIds = null)}
								aria-label={`${m.common_remove()}: ${m.common_accounts()} (${selectedAccountIds.length})`}
							>
								<span>{`${m.common_accounts()} (${selectedAccountIds.length})`}</span>
								<ThemeIcon role="close" class="size-3 text-muted-foreground" />
							</button>
						{/if}
						{#if selectedWorkspaceIds.length > 0}
							<button
								type="button"
								class="inline-flex h-7 items-center gap-1 rounded-full border border-border bg-muted/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:h-11"
								onclick={() => (selectedWorkspaceIds = [])}
								aria-label={`${m.common_remove()}: ${selectedWorkspaceLabel}`}
							>
								<span>{selectedWorkspaceLabel}</span>
								<ThemeIcon role="close" class="size-3 text-muted-foreground" />
							</button>
						{/if}
					</div>
				{/if}
				<div class="flex flex-wrap items-center gap-2">
					<div class="flex min-w-0 flex-1 items-center gap-1">
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={viewMode === 'month' ? m.calendar_previous() : m.calendar_previous_week()}
							onclick={() => changeMonth(-1)}
						>
							<ThemeIcon role="chevron-left" class="size-4" />
						</Button>
						<p class="min-w-0 flex-1 text-sm font-semibold sm:flex-none sm:px-2" aria-live="polite">
							{formatCalendarTitle()}
						</p>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={viewMode === 'month' ? m.calendar_next() : m.calendar_next_week()}
							onclick={() => changeMonth(1)}
						>
							<ThemeIcon role="chevron-right" class="size-4" />
						</Button>
						<Button variant="outline" size="sm" class="ms-1" onclick={goToToday}
							>{m.common_today()}</Button
						>
					</div>
					<div class="flex items-center gap-2 sm:ms-auto">
						{#if workspaceCtx.currentWorkspace?.role === 'admin'}
							<a
								class="hidden text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring lg:block"
								href={resolveAppPath('/settings?tab=general')}
								title={m.common_timezone() + ' · ' + viewerTimeZone}
								aria-label={m.common_timezone() + ' · ' + viewerTimeZone}
								>{timeZoneCity(viewerTimeZone)}</a
							>
						{:else}
							<span class="hidden text-xs text-muted-foreground lg:block" title={viewerTimeZone}
								>{timeZoneCity(viewerTimeZone)}</span
							>
						{/if}
						<div
							class="inline-flex gap-0.5 rounded-md border border-border/60 bg-muted p-0.5"
							role="group"
							aria-label={m.common_calendar()}
						>
							<Button
								variant="ghost"
								size="sm"
								class={cn(
									'h-7 px-2.5',
									viewMode === 'month'
										? 'bg-background font-medium text-foreground shadow-xs hover:bg-background'
										: 'text-muted-foreground hover:text-foreground'
								)}
								aria-pressed={viewMode === 'month'}
								onclick={() => changeView('month')}>{m.calendar_month_view()}</Button
							>
							<Button
								variant="ghost"
								size="sm"
								class={cn(
									'h-7 px-2.5',
									viewMode === 'week'
										? 'bg-background font-medium text-foreground shadow-xs hover:bg-background'
										: 'text-muted-foreground hover:text-foreground'
								)}
								aria-pressed={viewMode === 'week'}
								onclick={() => changeView('week')}>{m.calendar_week_view()}</Button
							>
						</div>
					</div>
				</div>
			</div>
		{/snippet}

		{#if loadError && completedLoadKey === loadKey}
			<div class="border-b py-2">
				<InlineNotice tone="error" message={loadError}>
					{#snippet actions()}
						<Button
							variant="outline"
							size="sm"
							disabled={loading}
							onclick={() => void loadCalendarData(loadKey, true)}
						>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			</div>
		{:else if errorMessage}
			<div class="border-b py-2">
				<InlineNotice
					tone="error"
					message={errorMessage}
					dismissLabel={m.common_close()}
					onDismiss={() => (errorMessage = '')}
				/>
			</div>
		{:else if successMessage}
			<div class="border-b py-2">
				<InlineNotice
					tone="success"
					message={successMessage}
					dismissLabel={m.common_close()}
					onDismiss={() => (successMessage = '')}
				/>
			</div>
		{/if}

		<div
			bind:this={calendarContent}
			data-calendar-content
			class="@container -mx-4 min-h-0 flex-1 overflow-auto px-4 sm:mx-0 sm:px-0"
		>
			{#if initialLoading}
				<PageLoading layout="calendar" label={m.common_loading()} />
			{:else if loadError && completedLoadKey !== loadKey}
				<EmptyState
					themeIconRole="calendar"
					title={m.calendar_failed_load()}
					description={loadError === m.calendar_failed_load() ? undefined : loadError}
					actionLabel={m.common_retry()}
					onAction={() => void loadCalendarData(loadKey, true)}
					variant="muted"
				/>
			{:else}
				{#if filteredEmpty}
					<InlineNotice
						tone="info"
						class="mb-5 flex-col items-stretch sm:flex-row sm:items-center"
						message={m.calendar_no_matching_body()}
					>
						{#snippet actions()}
							<Button variant="outline" size="sm" onclick={clearFilters}
								>{m.common_clear_filters()}</Button
							>
						{/snippet}
					</InlineNotice>
				{/if}
				<section
					class="compact-calendar grid min-w-0 gap-4"
					aria-label={viewMode === 'week' ? m.calendar_week_grid() : m.calendar_month_grid()}
				>
					<div
						data-testid="calendar-date-picker"
						class="-mx-4 self-start border-y bg-card px-1 py-2 sm:mx-0 sm:rounded-lg sm:border sm:px-2"
					>
						<div class="grid grid-cols-7">
							{#each weekdayLabels as label (label)}
								<span class="py-2 text-center text-xs font-medium text-muted-foreground"
									>{label}</span
								>
							{/each}
						</div>
						<div class="grid grid-cols-7">
							{#each displayDays as day (day.key)}
								{@const dayItems = itemsByDay.get(day.key) ?? []}
								<button
									type="button"
									data-calendar-date={day.key}
									tabindex={compactTabStop === day.key ? 0 : -1}
									aria-label={formatAgendaDate(day.date)}
									aria-describedby={`calendar-date-count-${day.key}`}
									aria-pressed={selectedCompactDay.key === day.key}
									aria-current={day.today ? 'date' : undefined}
									class={cn(
										'relative flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-md text-sm tabular-nums hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
										day.outsideMonth && 'text-muted-foreground',
										day.today && 'font-bold underline underline-offset-4',
										selectedCompactDay.key === day.key &&
											'bg-primary text-primary-foreground hover:bg-primary'
									)}
									onclick={() => {
										selectedCompactDateKey = day.key;
										focusedCompactDateKey = day.key;
									}}
									onkeydown={(event) => void onCompactDateKeyDown(event, day)}
								>
									<span>{day.date.getDate()}</span>

									<span class="flex h-1 items-center gap-0.5" aria-hidden="true">
										{#if plans?.has(day.key)}<span
												class="size-1.5 rounded-full border border-current"
											></span>{/if}
										{#each dayItems.slice(0, 3) as item (item.key)}
											<span class="size-1 rounded-full bg-current"></span>
										{/each}
									</span>

									<span class="sr-only" id={`calendar-date-count-${day.key}`}
										>{formatDayPostCount(dayItems.length)}{#if plans?.has(day.key)}
											· {m.scratchpad_calendar_items({
												count: plans.get(day.key)?.length ?? 0
											})}{/if}</span
									>
								</button>
							{/each}
						</div>
					</div>
					<section
						class="min-w-0"
						data-calendar-agenda-day={selectedCompactDay.key}
						aria-label={formatAgendaDate(selectedCompactDay.date)}
					>
						<div class="mb-2 flex items-center justify-between gap-3">
							<div class="min-w-0">
								<h2 class="text-sm font-semibold">{formatAgendaDate(selectedCompactDay.date)}</h2>
								{#if compactDayItems.length}
									<p class="mt-1 text-xs text-muted-foreground">
										{formatDayPostCount(compactDayItems.length)}
									</p>
								{/if}
							</div>
							{#if !isPastDay(selectedCompactDay)}
								<Button
									variant="outline"
									size="sm"
									class="gap-1.5"
									onclick={() => createPostOnDate(selectedCompactDay.date)}
								>
									<ThemeIcon role="add" class="size-4" />{m.common_create_post()}
								</Button>
							{/if}
						</div>
						{@render tentative(selectedCompactDay.key)}
						{#if compactDayItems.length === 0 && !plans?.has(selectedCompactDay.key)}
							<EmptyState
								themeIconRole="calendar"
								title={m.calendar_no_posts_on_day()}
								size="sm"
								variant="muted"
							/>
						{:else}
							<div class="divide-y border-y">
								{#each compactDayItems as item (item.key)}
									<button
										type="button"
										class="flex w-full items-start gap-3 py-4 text-start transition-colors hover:bg-muted/45 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
										onclick={() => openItem(item)}
									>
										<time
											datetime={item.occursAt}
											class="w-14 shrink-0 pt-0.5 text-xs font-medium text-muted-foreground tabular-nums"
											>{formatTime(item.occursAt)}</time
										>
										<span class="min-w-0 flex-1">
											<span class="line-clamp-2 block text-sm leading-snug font-medium"
												>{item.title}</span
											>

											<span
												class="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
											>
												<Badge>{itemStatusLabel(item)}</Badge>
												{#if item.review?.prominent}<span class="font-medium text-foreground"
														>{item.review.label}</span
													>{/if}
												<span>{item.workspaceName}</span>
												{#each item.accounts.slice(0, 3) as account (account.id)}<span
														class="inline-flex max-w-28 items-center gap-1"
														>{@render tinyAccountAvatar(account)}<span class="truncate"
															>{account.label}</span
														></span
													>{/each}
											</span>
										</span>
									</button>
								{/each}
							</div>
						{/if}
					</section>
				</section>

				{#if viewMode === 'month'}
					<section
						class="month-shell hidden min-w-0 rounded-lg border bg-card"
						aria-label={m.calendar_month_grid()}
					>
						<div class="sticky top-0 z-10 grid grid-cols-7 rounded-t-lg border-b bg-card">
							{#each days.slice(0, 7) as day (day.key)}
								<div
									class="truncate px-2 py-2.5 text-center text-sm font-medium text-muted-foreground"
								>
									{formatWorkspaceDate(day.date, { weekday: 'long' })}
								</div>
							{/each}
						</div>
						<div class="month-grid grid grid-cols-7 overflow-clip rounded-b-lg">
							{#each days as day (day.key)}
								{@const dayItems = itemsByDay.get(day.key) ?? []}
								{@const visibleLimit = plans?.has(day.key) ? monthChipLimit - 1 : monthChipLimit}
								<div
									role="group"
									aria-label={formatAgendaDate(day.date)}
									data-calendar-day={day.key}
									class={cn(
										'group/day relative flex min-h-16 min-w-0 flex-col border-e border-b bg-card p-1.5 transition-colors nth-[7n]:border-e-0 nth-last-[-n+7]:border-b-0 motion-reduce:transition-none @4xl:p-2 pointer-coarse:px-0.5',
										(day.outsideMonth || isPastDay(day)) && 'bg-muted/50 text-muted-foreground',
										dropTargetKey === day.key && 'bg-primary/10 ring-2 ring-primary ring-inset'
									)}
									ondragover={(event) => onDragOver(event, day)}
									ondragleave={() => onDragLeave(day)}
									ondrop={(event) => onDrop(event, day)}
								>
									<div class="mb-1 flex min-h-6 items-center">
										<button
											type="button"
											class={cn(
												'flex size-6 items-center justify-center rounded-full text-sm font-medium tabular-nums hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
												day.today &&
													'bg-accent font-semibold text-accent-foreground ring-1 ring-primary/40'
											)}
											aria-label={m.calendar_view_day_posts({
												count: dayItems.length,
												date: formatAgendaDate(day.date)
											})}
											onclick={() => openMonthDay(day)}>{day.date.getDate()}</button
										>
										{#if !isPastDay(day) && workspaceCtx.currentWorkspace?.can_edit}
											<button
												type="button"
												class={cn(
													'ms-auto grid size-6 place-items-center rounded text-muted-foreground opacity-0 group-focus-within/day:opacity-100 group-hover/day:opacity-100 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:opacity-100',
													dropTargetKey === day.key && 'invisible'
												)}
												aria-label={`${m.common_create_post()} ${formatAgendaDate(day.date)}`}
												onclick={() => createPostOnDate(day.date)}
												><ThemeIcon role="add" class="size-4" /></button
											>
										{/if}
									</div>
									<div class="grid min-w-0 gap-1">
										{#each dayItems.slice(0, visibleLimit) as item (item.key)}
											{@const media = item.publication
												? publicationPreviewMedia(item.publication)
												: undefined}
											<button
												type="button"
												draggable={item.movable}
												data-calendar-item
												class={cn(
													'month-event @container/chip flex h-6 min-w-0 items-center gap-1 overflow-hidden rounded-md border bg-background px-1 text-start text-xs text-card-foreground shadow-xs transition-colors hover:border-primary/60 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none @4xl:px-1.5',
													item.tentative &&
														'border-dashed border-muted-foreground/50 text-muted-foreground',
													draggingKey === item.key && 'opacity-50',
													reschedulingKey === item.key && 'pointer-events-none opacity-60'
												)}
												data-calendar-tentative={item.tentative ? '' : undefined}
												aria-label={itemCardLabel(item)}
												title={[
													formatTime(item.occursAt),
													itemCardLabel(item),
													itemStatusLabel(item),
													item.workspaceName
												].join(' · ')}
												ondragstart={(event) => onDragStart(event, item)}
												ondragend={onDragEnd}
												onclick={() => openItem(item)}
											>
												{#if item.platforms.length}
													<PlatformIcon platform={item.platforms[0]} class="size-3.5 shrink-0" />
													{#if item.platforms.length > 1}<span
															class="-ms-1 hidden shrink-0 text-muted-foreground @min-[8rem]/chip:inline"
															>+{item.platforms.length - 1}</span
														>{/if}
												{/if}
												<time class="shrink-0 font-medium whitespace-nowrap tabular-nums"
													>{formatTime(item.occursAt)}</time
												>
												{#if activeWorkspaceIds.length > 1}<span
														class="size-1.5 shrink-0 rounded-full"
														style={workspaceDotStyle(item.workspaceId)}
														aria-hidden="true"
													></span>{/if}
												<span
													class="hidden min-w-0 flex-1 truncate text-muted-foreground @min-[6.5rem]/chip:block"
													dir="auto">{item.title}</span
												>
												{@render chipStatus(item)}
												{#if media?.mime_type.startsWith('image/')}
													<MediaPreviewImage
														mediaId={media.id}
														alt=""
														thumbnailSize="sm"
														class="hidden size-[1.125rem] shrink-0 rounded-sm object-cover @min-[7rem]/chip:block"
													/>
												{/if}
											</button>
										{/each}
										{@render tentative(day.key, true)}
									</div>
									{#if dayItems.length > visibleLimit}
										<button
											type="button"
											class="ms-auto mt-auto rounded px-1 pt-1.5 pb-0.5 text-xs font-medium text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
											aria-label={m.calendar_view_day_posts({
												count: dayItems.length,
												date: formatAgendaDate(day.date)
											})}
											onclick={() => openMonthDay(day)}
											>{m.scratchpad_more_day({ count: dayItems.length - visibleLimit })}</button
										>
									{/if}
								</div>
							{/each}
						</div>
					</section>
				{:else}
					<section
						bind:this={weekScrollElement}
						use:scrollWeekToWorkingHours
						class="week-shell hidden h-full overflow-auto rounded-lg border bg-card"
						aria-label={m.calendar_week_grid()}
					>
						<div>
							<div
								class="sticky top-0 z-30 grid grid-cols-[4.5rem_repeat(7,minmax(0,1fr))] border-b bg-background/95 backdrop-blur"
							>
								<Tip label={viewerTimeZone}>
									{#snippet trigger(tipProps)}
										<div
											{...tipProps}
											tabindex="-1"
											class="min-w-0 border-e px-1 py-2 text-xs text-muted-foreground"
										>
											<span class="block truncate">{timeZoneCity(viewerTimeZone)}</span>
										</div>
									{/snippet}
								</Tip>
								{#each weekDays as day (day.key)}
									<div
										class={cn(
											'border-e px-2 py-2 text-center last:border-e-0',
											day.today && 'bg-primary/[0.045]'
										)}
									>
										<div class="text-xs font-medium text-muted-foreground">
											{formatWorkspaceDate(day.date, { weekday: 'short' })}
										</div>
										<div
											class="mt-0.5 flex items-center justify-center gap-1.5 text-sm font-semibold"
										>
											<span>{day.date.getDate()}</span>
											{#if (itemsByDay.get(day.key)?.length ?? 0) > 0}
												<Badge class="bg-muted text-muted-foreground">
													{m.calendar_day_item_count({
														count: itemsByDay.get(day.key)?.length ?? 0
													})}
												</Badge>
											{/if}
										</div>
										{@render tentative(day.key, true)}
									</div>
								{/each}
							</div>
							<div
								bind:this={weekBodyElement}
								role="presentation"
								ondragover={onWeekDraftDragOver}
								ondragleave={onWeekDraftDragLeave}
								ondrop={onWeekDraftDrop}
							>
								{#each weekHours as hour (hour)}
									<div class="grid grid-cols-[4.5rem_repeat(7,minmax(0,1fr))]">
										<div
											data-week-time-gutter={hour === 0 ? '' : undefined}
											class="border-e border-b px-1 pt-1 text-end text-xs whitespace-nowrap text-muted-foreground tabular-nums"
										>
											{formatClockHour(hour)}
										</div>
										{#each weekDays as day (day.key)}
											{@const hourItems = itemsForHour(day, hour)}
											<div
												role="group"
												aria-label={`${formatAgendaDate(day.date)} ${formatClockHour(hour)}`}
												class={cn(
													'week-hour relative h-20 border-e border-b last:border-e-0 pointer-coarse:h-[6.25rem]',
													day.today && 'bg-primary/[0.025]'
												)}
											>
												<button
													type="button"
													class="absolute inset-0 w-full cursor-crosshair focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:cursor-not-allowed"
													disabled={isPastDay(day)}
													aria-label={`${m.common_create_post()} ${day.key} ${formatClockHour(hour)}`}
													onclick={(event) => createPostOnDate(day.date, snappedTime(event, hour))}
												></button>

												{#each hourItems.slice(0, hourItems.length > 2 ? 1 : 2) as item, index (item.key)}
													<button
														type="button"
														data-calendar-week-item
														data-calendar-tentative={item.tentative ? '' : undefined}
														class={cn(
															'@container/chip absolute start-1 end-1 z-10 h-[calc(50%-0.25rem)] touch-none rounded-md border px-1 text-start text-xs shadow-xs transition-[opacity,box-shadow,border-color] hover:shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
															item.movable && 'cursor-grab active:cursor-grabbing',
															itemTone(item),
															draggingKey === item.key && 'border-dashed opacity-30 shadow-none',
															reschedulingKey === item.key && 'pointer-events-none opacity-60'
														)}
														style:top={`calc(${hourItems.length > 1 ? index * 50 : Math.min(50, (timeParts(item.occursAt).minute / 60) * 100)}% + 0.125rem)`}
														title={`${formatTime(item.occursAt)} · ${itemCardLabel(item)}`}
														aria-label={itemCardLabel(item)}
														onpointerdown={(event) => onWeekPointerDown(event, item)}
														onpointermove={onWeekPointerMove}
														onpointerup={onWeekPointerUp}
														onpointercancel={onWeekPointerCancel}
														onlostpointercapture={onWeekPointerCaptureLost}
														onkeydown={onWeekItemKeyDown}
														onclick={(event) => onWeekItemClick(event, item)}
													>
														<span
															class="flex flex-wrap items-center gap-x-1 font-medium @min-[9rem]/chip:flex-nowrap"
														>
															{#if !item.movable}<ThemeIcon
																	role="lock"
																	class="hidden size-3 shrink-0 @min-[5rem]/chip:block"
																/>{:else if item.tentative}<ThemeIcon
																	role="edit"
																	class="hidden size-3 shrink-0 @min-[5rem]/chip:block"
																/>{/if}
															<time class="shrink-0 whitespace-nowrap tabular-nums"
																>{formatTime(item.occursAt)}</time
															>
															{#if item.review?.prominent}<ProtectedIcon
																	icon="pending"
																	class="hidden size-3 shrink-0 @min-[5rem]/chip:block"
																/>{/if}
															<span
																class="min-w-0 basis-full truncate leading-tight @min-[9rem]/chip:flex-1"
																dir="auto">{item.title}</span
															>
															{#if item.accounts.length > 0}
																<!-- Decorative avatar stack: the button label already announces the account count. -->
																<span
																	class="hidden shrink-0 items-center -space-x-1 @min-[9rem]/chip:flex"
																	aria-hidden="true"
																>
																	{#each item.accounts.slice(0, 3) as account (account.id)}
																		{@render tinyAccountAvatar(account)}
																	{/each}
																</span>
															{/if}
														</span>
													</button>
												{/each}
												{#if hourItems.length > 2}
													<button
														type="button"
														class="absolute start-1 end-1 bottom-0.5 z-10 h-[calc(50%-0.25rem)] rounded-md border bg-muted px-1 text-xs font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
														aria-label={m.calendar_view_day_posts({
															count: itemsByDay.get(day.key)?.length ?? 0,
															date: formatAgendaDate(day.date)
														})}
														onclick={() => openMonthDay(day)}
														>{m.scratchpad_more_day({ count: hourItems.length - 1 })}</button
													>
												{/if}
											</div>
										{/each}
									</div>
								{/each}
							</div>
						</div>
					</section>
				{/if}
			{/if}
		</div>
	</PageContainer>
</div>

{#if draftWeekTarget && draftDrag.current}
	<div
		class="pointer-events-none fixed z-50 flex items-center truncate rounded-md border-2 border-dashed border-primary bg-primary/10 px-2 text-xs font-medium text-foreground"
		style:left={`${draftWeekTarget.left}px`}
		style:top={`${draftWeekTarget.top}px`}
		style:width={`${draftWeekTarget.width}px`}
		style:height={`${draftWeekTarget.height}px`}
		data-calendar-draft-drop-target
		aria-hidden="true"
	>
		{formatWeekDragTarget(draftWeekTarget.day, draftWeekTarget.time)}
	</div>
{/if}

{#if weekDragView}
	<CalendarDragOverlay
		title={weekDragView.item.title}
		accounts={weekDragView.item.accounts}
		target={weekDragView.target}
		targetLabel={weekDragView.targetLabel}
		width={weekDragView.width}
		height={weekDragView.height}
		bind:overlayElement={weekDragOverlayElement}
	/>
{/if}

<Sheet.Root open={monthDayOpen} onOpenChange={handleMonthDayOpenChange}>
	<Sheet.Content side="right" class="w-full! p-0 sm:max-w-lg!" data-testid="calendar-day-drawer">
		<Sheet.Header class="border-b px-4 py-4 pe-14 sm:px-5">
			<div class="flex items-center justify-between gap-3">
				<div class="min-w-0">
					<Sheet.Title class="truncate text-base font-semibold">
						{selectedMonthDay ? formatAgendaDate(selectedMonthDay.date) : ''}
					</Sheet.Title>
					<Sheet.Description class="mt-1 text-sm">
						{formatDayPostCount(selectedMonthDayItems.length)}
					</Sheet.Description>
				</div>
				{#if selectedMonthDay && !isPastDay(selectedMonthDay)}
					<Button size="sm" onclick={createPostFromMonthDay}>
						<ThemeIcon role="add" class="me-1.5 size-4" />
						{m.common_create_post()}
					</Button>
				{/if}
			</div>
		</Sheet.Header>

		<div class="min-h-0 flex-1 overflow-y-auto px-4 sm:px-5">
			{#if selectedMonthDay}{@render tentative(selectedMonthDay.key)}{/if}
			<div class="divide-y">
				{#each selectedMonthDayItems as item (item.key)}
					<button
						type="button"
						class="flex w-full items-start gap-3 py-4 text-start transition-colors hover:bg-muted/35 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
						onclick={() => openItem(item)}
					>
						<time
							class="w-14 shrink-0 pt-0.5 text-xs font-medium text-muted-foreground tabular-nums"
						>
							{formatTime(item.occursAt)}
						</time>
						<span class="min-w-0 flex-1">
							<span class="line-clamp-2 text-sm leading-snug font-medium">{item.title}</span>
							<span class="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
								<span class="inline-flex items-center gap-1.5">
									<span
										class="size-2 rounded-full"
										style={workspaceDotStyle(item.workspaceId)}
										aria-hidden="true"
									></span>
									<span>{item.workspaceName}</span>
								</span>
								<span>{itemStatusLabel(item)}</span>
								{#if item.review}<span
										class={item.review.prominent ? 'font-medium text-foreground' : ''}
										>{item.review.label}</span
									>{/if}
								{#if item.accounts.length > 0}
									<!-- Decorative avatar stack: the sr-only label announces the account count. -->
									<span class="sr-only">{accountCountLabel(item.accounts.length)}</span>
									<span class="flex items-center -space-x-1" aria-hidden="true">
										{#each item.accounts.slice(0, 5) as account (account.id)}
											<Tip label={account.label} hint={platformLabel(account.platform)}>
												{#snippet trigger(tipProps)}
													<span {...tipProps} tabindex="-1">
														<SocialAccountAvatar
															name={account.label}
															platform={account.platform}
															avatarUrl={account.avatarUrl}
															size="sm"
														/>
													</span>
												{/snippet}
											</Tip>
										{/each}
										{#if item.accounts.length > 5}
											<span
												class="flex size-6 items-center justify-center rounded-full border border-border bg-muted text-xs font-medium text-muted-foreground ring-2 ring-background"
											>
												{m.calendar_more_accounts({ count: item.accounts.length - 5 })}
											</span>
										{/if}
									</span>
								{/if}
							</span>
						</span>
					</button>
				{/each}
			</div>
		</div>
	</Sheet.Content>
</Sheet.Root>

<style>
	/* Size the grid to the space left by the sidebar. A touch laptop still has room
	   for a full week. Only narrow calendars need a separate day agenda. */
	@container (min-width: 42rem) {
		.compact-calendar {
			display: none;
		}
		.month-shell {
			display: grid;
		}
		.week-shell {
			display: block;
		}
	}
	.month-shell {
		grid-template-rows: auto 1fr;
		min-height: 100%;
	}
	.month-grid {
		grid-auto-rows: minmax(max-content, auto);
	}
	.week-hour {
		background-image: linear-gradient(
			to bottom,
			transparent calc(25% - 0.5px),
			color-mix(in oklch, var(--border) 55%, transparent) 25%,
			transparent calc(25% + 0.5px),
			transparent calc(50% - 0.5px),
			color-mix(in oklch, var(--border) 55%, transparent) 50%,
			transparent calc(50% + 0.5px),
			transparent calc(75% - 0.5px),
			color-mix(in oklch, var(--border) 55%, transparent) 75%,
			transparent calc(75% + 0.5px)
		);
	}
</style>
