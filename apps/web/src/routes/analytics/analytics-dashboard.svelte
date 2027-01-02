<script lang="ts">
	import { externalHref, openExternal } from '#lib/leave-app.ts';
	import { SvelteSet } from 'svelte/reactivity';
	import { onDestroy, untrack } from 'svelte';
	import { createInfiniteQuery, createQuery } from '@tanstack/svelte-query';
	import {
		accountFeaturesQueryOptions,
		analyticsOverviewQueryOptions,
		analyticsQueryKeys,
		appendAnalyticsContentPage,
		OpenPostQueryError,
		type AnalyticsRangeDays
	} from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import {
		accountDays,
		audienceByNetwork,
		chartRange,
		dailyValues,
		networkProfiles,
		profileAxes,
		signedValue,
		type AnalyticsMeasure
	} from '#lib/analytics-chart.ts';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import AnalyticsDateRange from '#lib/components/analytics-date-range.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import EmptyPicture from '#lib/components/empty-picture.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import SocialSetControl from '#lib/components/social-set-control.svelte';
	import { apiProblem, toUserMessage } from '#lib/errors.ts';
	import { allFeatureEffectiveDisabled, collectiveDisabledReason } from '#lib/feature-disabled.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { ideate } from '#lib/post-builder/ideate.svelte.ts';
	import { analyticsQueryAPI } from '#lib/query/analytics.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { featureQueryAPI } from '#lib/query/features.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { referenceSaver } from '#lib/scratchpad/client.ts';
	import { postReference } from '#lib/scratchpad/save-reference.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { showToast } from '#lib/toast.ts';
	import { formatSocialAccountName, getPlatformName } from '#lib/utils.ts';
	import AccountDailyReport from './account-daily-report.svelte';
	import Audience from './audience.svelte';
	import BestPosts from './best-posts.svelte';
	import ExportMenu from './export-menu.svelte';
	import DayChart from './day-chart.svelte';
	import MeasureCards from './measure-cards.svelte';
	import NetworkProfile from './network-profile.svelte';
	import Networks from './networks.svelte';
	import PostingTimes from './posting-times.svelte';
	import { formatDateTime } from '#lib/relative-time.ts';
	import { formatCompactCount } from '#lib/format-number.ts';

	type AnalyticsOverview = components['schemas']['Overview'];
	type AnalyticsAccount = components['schemas']['AccountOverview'];
	type AnalyticsContent = components['schemas']['ContentOverview'];
	type RangeDays = AnalyticsRangeDays;

	const rangePresets: RangeDays[] = [0, 7, 30, 90, 365];
	let rangeDays = $state<RangeDays>(
		rangePresets.find((days) => String(days) === page.url.searchParams.get('days')) ?? 30
	);
	let rangeFrom = $state(page.url.searchParams.get('from') ?? '');
	let rangeTo = $state(page.url.searchParams.get('to') ?? '');
	const rangeLabel = $derived(
		rangeFrom && rangeTo
			? formatDayRange(rangeFrom, rangeTo)
			: rangeDays === 0
				? m.analytics_range_all()
				: rangeDays === 365
					? m.analytics_range_year()
					: m.analytics_range_days({ days: rangeDays })
	);
	let selectedAccountIDs = $state<string[]>([]);
	let selectedSetID = $state('');
	// The page remounts this view for each Workspace, so selections start clean.
	const selectedAccountWorkspaceID = workspaceCtx.currentWorkspace?.id ?? '';
	let measure = $state<AnalyticsMeasure>('visibility');
	// Followers belong to accounts, so posts keep their visibility order then.
	const sortMode = $derived(measure === 'engagement' ? 'engagement' : 'visibility');
	let refreshing = $state(false);
	let refreshSequence = 0;
	let repurposingReferenceKey = $state('');
	let handledRepurposeURL = $state('');
	let toastMessage = $state('');
	let toastTone = $state<'success' | 'error'>('success');

	const currentWorkspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const canEdit = $derived(workspaceCtx.currentWorkspace?.can_edit ?? false);
	const queryAccountIDs = $derived(
		selectedAccountWorkspaceID === currentWorkspaceID ? selectedAccountIDs : []
	);

	const analyticsQuery = createInfiniteQuery(() =>
		analyticsOverviewQueryOptions(analyticsQueryAPI, currentWorkspaceID, {
			days: rangeDays,
			from: rangeFrom,
			to: rangeTo,
			accountIds: queryAccountIDs,
			sort: sortMode,
			limit: 50
		})
	);
	// A sort change can reuse the same measurements. A different account or date range
	// can only reuse the account picker until its own measurements arrive.
	const reportScope = $derived(
		JSON.stringify([currentWorkspaceID, queryAccountIDs, rangeDays, rangeFrom, rangeTo])
	);
	let loadedScope = $state('');
	const changingReport = $derived(analyticsQuery.isPlaceholderData && loadedScope !== reportScope);
	const overview = $derived(
		changingReport ? null : combineAnalyticsPages(analyticsQuery.data?.pages ?? [])
	);
	const accounts = $derived(analyticsQuery.data?.pages[0]?.accounts ?? []);
	const scopedAccounts = $derived(
		accounts.filter(
			(account) => queryAccountIDs.length === 0 || queryAccountIDs.includes(account.id)
		)
	);
	type FilterAccount = {
		id: string;
		platform: string;
		username: string;
		avatar_url?: string;
		inactive: boolean;
	};
	let historicalAccounts = $state<FilterAccount[]>([]);
	let catalogWorkspaceID = $state('');
	$effect(() => {
		if (!overview || analyticsQuery.isPlaceholderData) return;
		loadedScope = reportScope;
		const workspaceID = currentWorkspaceID;
		const history = (overview.performance ?? [])
			.filter((item) => !accounts.some((account) => account.id === item.account_id))
			.map((item) => ({
				id: item.account_id,
				platform: item.platform,
				username: item.username,
				avatar_url: item.avatar_url,
				inactive: true
			}));
		untrack(() => {
			const known = catalogWorkspaceID === workspaceID ? historicalAccounts : [];
			const merged = [
				...new Map([...known, ...history].map((account) => [account.id, account])).values()
			];
			catalogWorkspaceID = workspaceID;
			if (JSON.stringify(merged) !== JSON.stringify(historicalAccounts))
				historicalAccounts = merged;
		});
	});
	const filterAccounts = $derived([
		...accounts.map(({ id, platform, username, avatar_url }) => ({
			id,
			platform,
			username,
			avatar_url,
			inactive: false
		})),
		...(catalogWorkspaceID === currentWorkspaceID ? historicalAccounts : []).filter(
			(item) => !accounts.some((account) => account.id === item.id)
		)
	]);
	const pickerAccounts = $derived(
		filterAccounts.map((account) => ({
			id: account.id,
			platform: account.platform,
			account_id: account.id,
			account_username: account.username,
			account_avatar_url: account.avatar_url ?? '',
			slug: '',
			alias: account.inactive ? filterAccountName(account) : undefined
		}))
	);
	function selectAccounts(ids: string[]) {
		selectedAccountIDs = [...new Set(ids)].sort();
		selectedSetID = '';
	}
	const featuresQuery = createQuery(() =>
		accountFeaturesQueryOptions(
			featureQueryAPI,
			currentWorkspaceID,
			accounts.map((account) => account.id)
		)
	);
	const analyticsFeatures = $derived(featuresQuery.data ?? []);
	const loading = $derived(analyticsQuery.isFetching && !analyticsQuery.isFetchingNextPage);
	const loadingMore = $derived(analyticsQuery.isFetchingNextPage);
	const initialFeatureReadPending = $derived(
		Boolean(overview && accounts.length > 0 && featuresQuery.isPending && !featuresQuery.data)
	);
	const error = $derived(
		analyticsQuery.isError && !analyticsQuery.data
			? toUserMessage(analyticsQuery.error, m.analytics_failed_load())
			: overview && accounts.length > 0 && featuresQuery.isError && !featuresQuery.data
				? toUserMessage(featuresQuery.error, m.analytics_failed_load())
				: ''
	);
	const backgroundError = $derived(
		analyticsQuery.isError && analyticsQuery.data && !analyticsQuery.isFetchNextPageError
			? toUserMessage(analyticsQuery.error, m.analytics_failed_load())
			: featuresQuery.isError && overview
				? toUserMessage(featuresQuery.error, m.analytics_failed_load())
				: ''
	);
	const contentItems = $derived(overview?.content ?? []);
	/** Followers are read as change. The audience itself is one plain number beside it. */
	const formatChange = (value: number) => signedValue(value, formatCompactCount);
	const timezone = $derived(workspaceCtx.settings.timezone || 'UTC');
	const chartDates = $derived(overview && chartRange(overview, rangeFrom, rangeTo, timezone));
	const chartPeriod = $derived(
		chartDates
			? `${chartDates.from}_${chartDates.to}`
			: rangeDays === 0
				? 'all-time'
				: `last-${rangeDays}-days`
	);
	const axisDate = new Intl.DateTimeFormat(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	});
	const daysOf = (key: AnalyticsMeasure) =>
		dailyValues(key, overview?.trends, (date) => axisDate.format(new Date(`${date}T00:00:00Z`)));
	const days = $derived(daysOf(measure));
	const valuesOf = (key: AnalyticsMeasure, on = daysOf(key)) =>
		accountDays(key, overview?.trends, on);
	const accountValues = $derived(valuesOf(measure, days));
	const audience = $derived(audienceByNetwork(scopedAccounts, m.analytics_other_networks()));
	/** A shape needs three sides, so a network with fewer numbers cannot be compared. */
	const profiles = $derived.by(() => {
		const measured = (network: ReturnType<typeof networkProfiles>[number]) =>
			profileAxes.filter((axis) => network[axis] !== null).length;
		return networkProfiles(
			overview?.performance ?? [],
			valuesOf('visibility'),
			valuesOf('engagement')
		)
			.filter((network) => measured(network) >= 3)
			.toSorted(
				(left, right) =>
					measured(right) - measured(left) ||
					(right.visibility ?? right.engagement ?? 0) - (left.visibility ?? left.engagement ?? 0)
			);
	});
	const measureLabel = $derived(
		measure === 'followers'
			? m.analytics_summary_followers()
			: measure === 'engagement'
				? m.analytics_summary_engagement()
				: m.analytics_views()
	);
	/** Said only when the number leaves accounts out. The rows below say why for each. */
	const coverage = $derived.by(() => {
		const rows = overview?.performance ?? [];
		const measured = rows.filter(
			(item) => item.platform !== 'youtube' && accountValues.has(item.account_id)
		).length;
		return measured === rows.length
			? ''
			: m.analytics_account_coverage({ measured, total: rows.length });
	});
	const suggested = $derived(
		(overview?.takeaways ?? []).flatMap((item) =>
			item.kind === 'repurpose_post' && item.reference?.rendition_id
				? [item.reference.rendition_id]
				: []
		)
	);
	const accountLabel = $derived.by(() => {
		if (queryAccountIDs.length === 0) return m.common_all_accounts();
		const only = filterAccounts.find((account) => account.id === queryAccountIDs[0]);
		return queryAccountIDs.length === 1 && only
			? filterAccountName(only)
			: m.analytics_account_total({ count: queryAccountIDs.length });
	});
	const singleAccountID = $derived(
		queryAccountIDs.length === 1
			? queryAccountIDs[0]
			: queryAccountIDs.length === 0 && scopedAccounts.length === 1
				? scopedAccounts[0]?.id
				: undefined
	);
	const dailyReport = $derived(
		singleAccountID && overview?.account_daily_report?.account_id === singleAccountID
			? overview.account_daily_report
			: undefined
	);
	const hasMeasurements = $derived(
		Boolean(dailyReport?.days.length) ||
			dailyReport?.current_followers != null ||
			scopedAccounts.some((account) => Boolean(account.last_synced_at)) ||
			contentItems.some((item) => Boolean(item.collected_at || item.last_synced_at)) ||
			Object.values(overview?.period_totals ?? {}).some((total) => total.value != null)
	);
	const initialLoading = $derived(
		Boolean(currentWorkspaceID) &&
			!error &&
			(changingReport ||
				(analyticsQuery.isPending && !analyticsQuery.data) ||
				initialFeatureReadPending)
	);
	const analyticsAllDisabled = $derived(
		(overview?.accounts?.length ?? 0) > 0 &&
			allFeatureEffectiveDisabled(analyticsFeatures, 'analytics')
	);
	const analyticsReason = $derived(
		collectiveDisabledReason(analyticsFeatures, 'analytics', { includeGeneric: false })
	);
	const analyticsEmptyIsFeatureDisabled = $derived(
		analyticsAllDisabled && !hasMeasurements && !initialLoading && !error
	);
	const showAnalyticsDisabledNotice = $derived(analyticsAllDisabled && hasMeasurements);
	$effect(() => {
		const requestURL = page.url.href;
		const actorID = $auth.user?.id;
		const params = new URL(requestURL).searchParams;
		const workspaceID = params.get('workspace');
		if (params.get('repurpose_type') !== 'openpost' || !workspaceID || !actorID) return;
		let active = true;
		const isCurrent = () => active && $auth.user?.id === actorID && page.url.href === requestURL;
		untrack(() => {
			if (currentWorkspaceID === workspaceID) return;
			void workspaceCtx
				.initialize(workspaceID, { selectionIsCurrent: isCurrent })
				.then(() => {
					if (!isCurrent() || currentWorkspaceID === workspaceID) return;
					toastTone = 'error';
					toastMessage = m.analytics_repurpose_failed();
				})
				.catch(() => {
					if (!isCurrent()) return;
					toastTone = 'error';
					toastMessage = m.analytics_repurpose_failed();
				});
		});
		return () => {
			active = false;
		};
	});

	$effect(() => {
		const params = page.url.searchParams;
		if (
			params.get('repurpose_type') !== 'openpost' ||
			!canEdit ||
			!analyticsQuery.isSuccess ||
			analyticsQuery.isPlaceholderData ||
			analyticsQuery.isFetching ||
			!overview ||
			!currentWorkspaceID ||
			params.get('workspace') !== currentWorkspaceID ||
			handledRepurposeURL === page.url.href
		)
			return;
		const publicationID = params.get('repurpose_publication_id') || '';
		const renditionID = params.get('repurpose_rendition_id') || '';
		if (!publicationID || !renditionID) return;
		handledRepurposeURL = page.url.href;
		const url = new URL(page.url.href);

		for (const name of ['repurpose_type', 'repurpose_publication_id', 'repurpose_rendition_id'])
			url.searchParams.delete(name);

		goto(url, { shallow: true, replace: true, state: page.state });

		void repurposeReference({
			type: 'openpost',
			publication_id: publicationID,
			rendition_id: renditionID
		});
	});

	let mounted = true;
	onDestroy(() => {
		mounted = false;
	});
	async function loadMoreContent() {
		if (!overview?.content_next_cursor || loadingMore || analyticsQuery.isPlaceholderData) return;
		const scope = reportScope;
		const sort = sortMode;
		const result = await analyticsQuery.fetchNextPage();
		if (!result.isError || !mounted || scope !== reportScope || sort !== sortMode) return;
		toastTone = 'error';
		toastMessage = m.analytics_load_more_failed();
	}

	async function refreshAnalytics() {
		if (!currentWorkspaceID || refreshing || analyticsAllDisabled) return;
		const view = {
			session: captureQueryMutationSession(),
			sequence: ++refreshSequence,
			workspaceID: currentWorkspaceID
		} satisfies AnalyticsRefreshView;
		refreshing = true;
		try {
			const response = await client.POST('/analytics/refresh', {
				body: { workspace_id: view.workspaceID }
			});
			if (!settleQueryMutationSession(view.session, response.response)) return;
			if (response.error || !response.data) throw new Error(m.analytics_refresh_failed());
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				invalidate: [
					{
						queryKey: analyticsQueryKeys.all(view.workspaceID),
						refetchType: 'none'
					}
				]
			});
			if (!reconciled || !analyticsRefreshViewIsCurrent(view)) return;
			toastTone = 'success';
			toastMessage = m.analytics_refresh_queued({ count: response.data.queued });
		} catch {
			if (analyticsRefreshViewIsCurrent(view)) {
				toastTone = 'error';
				toastMessage = m.analytics_refresh_failed();
			}
		} finally {
			if (view.sequence === refreshSequence) refreshing = false;
		}
	}

	interface AnalyticsRefreshView {
		readonly session: QueryMutationSession;
		readonly sequence: number;
		readonly workspaceID: string;
	}

	function analyticsRefreshViewIsCurrent(view: AnalyticsRefreshView) {
		return (
			mounted &&
			view.sequence === refreshSequence &&
			view.workspaceID === currentWorkspaceID &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	function setDateRange(days: RangeDays, from: string, to: string) {
		rangeDays = days;
		rangeFrom = from;
		rangeTo = to;
		const url = new URL(page.url.href);
		url.searchParams.set('days', String(days));
		if (from && to) {
			url.searchParams.set('from', from);
			url.searchParams.set('to', to);
		} else {
			url.searchParams.delete('from');
			url.searchParams.delete('to');
		}
		// A shallow change would leave the old range behind Back.
		void goto(url, { replace: true, reset: false, state: page.state });
	}

	function combineAnalyticsPages(pages: AnalyticsOverview[]): AnalyticsOverview | null {
		return pages.reduce<AnalyticsOverview | null>(
			(combined, page) => (combined ? appendAnalyticsContentPage(combined, page) : page),
			null
		);
	}

	function retryReads() {
		if (analyticsQuery.isError) void analyticsQuery.refetch();
		if (featuresQuery.isError) void featuresQuery.refetch();
	}

	const checkingFreshness = new SvelteSet<string>();

	async function checkFreshness(item: AnalyticsContent) {
		const workspaceID = currentWorkspaceID;
		const key = item.rendition_id ?? '';
		if (!canEdit || !workspaceID || checkingFreshness.has(key)) return;
		const session = captureQueryMutationSession();
		checkingFreshness.add(key);
		try {
			const response = await client.POST('/analytics/repurpose/freshness', {
				body: { workspace_id: workspaceID, reference: item.reference }
			});
			if (!settleQueryMutationSession(session, response.response)) return;
			if (response.error || !response.data) throw apiProblem(response);
			await reconcileQueryMutation(queryClient, session, {
				invalidate: [{ queryKey: analyticsQueryKeys.all(workspaceID) }]
			});
		} catch (cause) {
			if (currentWorkspaceID !== workspaceID || !queryMutationSessionIsCurrent(session)) return;
			toastTone = 'error';
			toastMessage = toUserMessage(cause, m.freshness_failed());
		} finally {
			checkingFreshness.delete(key);
		}
	}

	async function repurposeContent(item: AnalyticsContent) {
		return repurposeReference(item.reference, item.rendition_id);
	}

	async function repurposeReference(
		reference: components['schemas']['ContentReference'],
		key = JSON.stringify(reference)
	) {
		if (!canEdit || !currentWorkspaceID || repurposingReferenceKey) return;
		const requestedWorkspaceID = currentWorkspaceID;
		const scope = reportScope;
		const session = captureQueryMutationSession();
		const current = () =>
			mounted && scope === reportScope && queryMutationSessionIsCurrent(session);
		repurposingReferenceKey = key;
		try {
			const response = await client.POST('/analytics/repurpose', {
				body: {
					workspace_id: requestedWorkspaceID,
					reference,
					range: { days: rangeDays, from: rangeFrom || undefined, to: rangeTo || undefined }
				}
			});
			if (!settleQueryMutationSession(session, response.response) || !current()) return;
			if (response.error || !response.data) {
				throw new OpenPostQueryError(m.analytics_repurpose_failed(), {
					status: response.response.status,
					detail: response.error?.detail
				});
			}
			// Nothing is saved until the person picks one of the posts it writes.
			ideate.show({
				workspaceId: requestedWorkspaceID,
				contextKey: `repurpose:${reference.rendition_id || key}`,
				input: {
					workspace_id: requestedWorkspaceID,
					idea: response.data.source_text.trim(),
					account_ids: response.data.destination_account_ids ?? [],
					direction: { tone_adjustment: m.analytics_repurpose_direction() }
				}
			});
		} catch (cause) {
			if (!current()) return;
			toastTone = 'error';
			toastMessage = toUserMessage(cause, m.analytics_repurpose_failed());
		} finally {
			repurposingReferenceKey = '';
		}
	}

	let externalPostsOpen = $state(false);
	const externalPostsPart = new OnDemand(
		() => import('./external-posts-panel.svelte'),
		() => externalPostsOpen,
		() => (externalPostsOpen = false)
	);

	let savingInspirationKey = $state('');

	/** Keeps the post as Scratchpad inspiration for a follow-up, beside Repurpose. */
	const saveReference = referenceSaver();
	async function saveInspiration(item: AnalyticsContent) {
		// Posts from outside OpenPost have no rendition, so the reference tells them apart.
		const key = item.rendition_id || JSON.stringify(item.reference);
		const requestedWorkspaceID = currentWorkspaceID;
		const body = postReference(requestedWorkspaceID, item);
		if (!canEdit || !body) return;
		savingInspirationKey = key;
		try {
			const note = await saveReference(`analytics:${key}`, body);
			if (!mounted || currentWorkspaceID !== requestedWorkspaceID) return;
			showToast(m.create_follow_saved(), 'success', {
				actionLabel: m.create_follow_view(),
				onAction: () => void goto(resolveAppPath(`/ideas#scratch-${note.id}`))
			});
		} catch (cause) {
			if (cause instanceof DOMException && cause.name === 'AbortError') return;
			if (!mounted || currentWorkspaceID !== requestedWorkspaceID) return;
			toastTone = 'error';
			toastMessage = toUserMessage(cause, m.create_follow_failed());
		} finally {
			if (savingInspirationKey === key) savingInspirationKey = '';
		}
	}

	/** A custom range as the locale writes it, such as "Jul 1 – 31, 2026". */
	function formatDayRange(from: string, to: string) {
		const start = new Date(`${from}T00:00:00Z`);
		const end = new Date(`${to}T00:00:00Z`);
		if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return `${from} – ${to}`;
		return new Intl.DateTimeFormat(getLocaleTag(), {
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			timeZone: 'UTC'
		}).formatRange(start, end);
	}

	function accountName(account: Pick<AnalyticsAccount, 'username' | 'platform'>): string {
		return formatSocialAccountName(account.username, account.platform) || account.platform;
	}

	function filterAccountName(account: FilterAccount) {
		const name = accountName(account);
		return account.inactive ? `${name} · ${m.settings_member_status_inactive()}` : name;
	}

	/** What can be done with a published post, beside opening it. */
	function postEntries(item: AnalyticsContent): ObjectMenuEntry[] {
		const id = item.rendition_id ?? '';
		const entries: ObjectMenuEntry[] = [];
		const external = item.reference.type === 'external';
		const externalURL = externalHref(item.external_url);
		if (externalURL)
			entries.push({
				kind: 'item',
				id: 'open',
				label: m.publication_view_on_platform({ platform: getPlatformName(item.platform) }),
				icon: 'external-link',
				run: () => openExternal(externalURL)
			});
		if (!canEdit) return entries;
		// Repurpose and freshness read the post OpenPost stored. A post made elsewhere has none.
		if (!external)
			entries.push({
				kind: 'item',
				id: 'repurpose',
				label: m.analytics_repurpose(),
				icon: 'repeat',
				disabled: Boolean(repurposingReferenceKey),
				reason: m.analytics_repurposing(),
				run: () => void repurposeContent(item)
			});
		if (postReference(currentWorkspaceID, item))
			entries.push({
				kind: 'item',
				id: 'inspiration',
				label: m.scratchpad_save_inspiration(),
				icon: 'idea',
				disabled: savingInspirationKey === (item.rendition_id || JSON.stringify(item.reference)),
				reason: m.common_saving(),
				run: () => void saveInspiration(item)
			});
		if (item.reference.publication_id && id && !item.freshness)
			entries.push({
				kind: 'item',
				id: 'freshness',
				label: m.freshness_check(),
				icon: 'calendar',
				disabled: checkingFreshness.has(id),
				reason: m.freshness_checking(),
				run: () => void checkFreshness(item)
			});
		return entries;
	}
</script>

<!--
THESIS: Analytics answers "is it working?", then where, when and with what.
OWN-WORLD: Each measure owns a colour, and choosing its card floods the chart below with it.
STORY: Read the totals, follow a spike to its post, see what each network is good at, post at a time that works.
FIRST VIEWPORT: Three measures with their trends, one full-width chart and the posts that moved it.
FORM: Totals, the previous period, rankings and usual results come from the server over the full range.
-->

<svelte:head>
	<title>{m.common_analytics()} · {appBranding.profile.display_name}</title>
</svelte:head>

{#snippet actions()}
	{#if filterAccounts.length > 0}
		<div class="flex min-w-0 flex-1 items-center gap-2 sm:justify-end">
			<Button href={resolveAppPath('/analytics/week')} variant="outline" class="shrink-0">
				{m.week_title()}
			</Button>
			<div class="min-w-0">
				<SocialSetControl
					mode="filter"
					workspaceId={currentWorkspaceID}
					accounts={pickerAccounts}
					selectedAccountIds={queryAccountIDs}
					bind:selectedSetId={selectedSetID}
					onApply={(set) => {
						selectedAccountIDs = (set?.accounts ?? []).map((item) => item.social_account_id);
					}}
					onToggle={(account) =>
						selectAccounts(
							queryAccountIDs.includes(account.id)
								? queryAccountIDs.filter((id) => id !== account.id)
								: [...queryAccountIDs, account.id]
						)}
					onClearAll={() => selectAccounts([])}
				/>
			</div>
			<div class="min-w-0">
				<AnalyticsDateRange
					days={rangeDays}
					from={rangeFrom}
					to={rangeTo}
					onchange={setDateRange}
				/>
			</div>
			<ExportMenu
				workspaceId={currentWorkspaceID}
				days={rangeDays}
				from={rangeFrom}
				to={rangeTo}
				{rangeLabel}
				accountIds={queryAccountIDs}
				{accountLabel}
				{timezone}
				includesYouTube={filterAccounts.some(
					(account) =>
						account.platform === 'youtube' &&
						(queryAccountIDs.length === 0 || queryAccountIDs.includes(account.id))
				)}
				disabled={!overview}
			/>
		</div>
	{/if}
{/snippet}

{#snippet externalPosts()}
	{#if accounts.length > 0}
		<Button
			variant="outline"
			size="sm"
			multiline
			aria-haspopup="dialog"
			data-testid="analytics-external-posts"
			onclick={() => (externalPostsOpen = true)}
		>
			{m.external_posts_open()}
		</Button>
	{/if}
{/snippet}

{#if externalPostsPart.component}
	<externalPostsPart.component
		bind:open={externalPostsOpen}
		workspaceId={currentWorkspaceID}
		accounts={accounts.map((account) => ({
			id: account.id,
			label: `${accountName(account)} · ${getPlatformName(account.platform)}`
		}))}
		initialAccountId={singleAccountID}
		{canEdit}
		{timezone}
	/>
{/if}

{#if toastMessage}
	<AppToast message={toastMessage} onDismiss={() => (toastMessage = '')} tone={toastTone} />
{/if}

<PageContainer
	title={m.common_analytics()}
	{actions}
	width="wide"
	loading={initialLoading}
	loadingMessage={m.common_loading()}
	loadingLayout="dashboard"
>
	{#if analyticsEmptyIsFeatureDisabled}
		<EmptyState
			themeIconRole="users"
			title={m.analytics_feature_disabled_title()}
			actionLabel={m.feature_disabled_open_details()}
			actionHref="/settings?tab=accounts"
			size="lg"
		/>
		{#if analyticsReason}
			<p
				class="mt-3 text-xs leading-5 text-muted-foreground"
				data-testid="analytics-disabled-reason"
			>
				{analyticsReason}
			</p>
		{/if}
	{:else if error}
		<InlineNotice tone="error" message={error}>
			{#snippet actions()}
				<Button variant="outline" size="sm" onclick={retryReads}>{m.common_retry()}</Button>
			{/snippet}
		</InlineNotice>
	{:else if filterAccounts.length === 0 || !overview}
		<EmptyState
			themeIconRole="users"
			title={m.analytics_no_accounts_title()}
			description={m.analytics_empty_body()}
			actionLabel={m.common_connect_an_account()}
			actionHref="/settings?tab=accounts"
			size="lg"
		>
			{#snippet picture()}<EmptyPicture of="analytics" />{/snippet}
		</EmptyState>
	{:else}
		{#if backgroundError}
			<AppToast
				message={backgroundError}
				tone="error"
				actionLabel={m.common_retry()}
				onAction={retryReads}
			/>
		{/if}
		<div class="frame space-y-10" aria-busy={loading}>
			{#if showAnalyticsDisabledNotice}
				<InlineNotice tone="warning" message={m.analytics_feature_disabled_notice()}>
					{#snippet actions()}
						<Button href="/settings?tab=accounts" variant="outline" size="sm">
							{m.feature_disabled_open_details()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}

			{#if dailyReport}
				<div class="space-y-6">
					{#key dailyReport.account_id}
						<AccountDailyReport
							report={dailyReport}
							permissionRequired={scopedAccounts[0]?.status === 'permission_required' ||
								overview.performance?.some(
									(item) =>
										item.account_id === dailyReport.account_id &&
										item.status === 'permission_required'
								) === true}
						/>
					{/key}
				</div>
			{:else if hasMeasurements}
				<div class="flex flex-col gap-6">
					<MeasureCards
						{overview}
						bind:measure
						panelId="analytics-chart"
						formatValue={formatCompactCount}
					/>
					<div id="analytics-chart" role="tabpanel" aria-labelledby="analytics-tab-{measure}">
						<DayChart
							workspaceId={currentWorkspaceID}
							period={{
								days: rangeDays,
								from: rangeFrom,
								to: rangeTo,
								accountIds: queryAccountIDs
							}}
							{overview}
							{days}
							values={accountValues}
							{measure}
							label={measureLabel}
							{timezone}
							{coverage}
							range={chartDates ? formatDayRange(chartDates.from, chartDates.to) : rangeLabel}
							filename={`openpost-${measure === 'visibility' ? 'views' : measure}-${chartPeriod}.png`}
							formatValue={measure === 'followers' ? formatChange : formatCompactCount}
						/>
					</div>
				</div>
				{#if audience.length > 1 || profiles.length > 1}
					<div class={['pair', audience.length > 1 && profiles.length > 1 && 'pair-two']}>
						{#if audience.length > 1}
							<Audience networks={audience} formatValue={formatCompactCount} />
						{/if}
						{#if profiles.length > 1}
							<NetworkProfile networks={profiles} formatValue={formatCompactCount} />
						{/if}
					</div>
				{/if}
				{#if overview.posting_times && contentItems.length > 0}
					<PostingTimes
						times={overview.posting_times}
						measure={sortMode}
						workspaceId={currentWorkspaceID}
						{timezone}
						weekStart={workspaceCtx.settings.week_start === 0 ? 0 : 1}
						{canEdit}
						canPlan={workspaceCtx.currentWorkspace?.role === 'admin'}
						{loading}
						formatValue={formatCompactCount}
					/>
				{/if}
			{:else if scopedAccounts.length === 0}
				<p class="text-sm text-muted-foreground">{m.analytics_daily_empty()}</p>
			{:else}
				<EmptyState
					themeIconRole="analytics"
					title={m.analytics_waiting_title()}
					description={m.analytics_waiting_description()}
					actionLabel={refreshing ? m.analytics_refreshing() : m.analytics_refresh()}
					onAction={refreshAnalytics}
					size="lg"
				>
					{#snippet picture()}<EmptyPicture of="analytics" />{/snippet}
				</EmptyState>
			{/if}
			{#if dailyReport || hasMeasurements || contentItems.length > 0}
				<div class="results">
					<BestPosts
						highlights={overview.highlights ?? []}
						content={contentItems}
						total={overview.content_total}
						posts={overview.posts ?? []}
						measure={dailyReport ? 'visibility' : measure}
						{suggested}
						{timezone}
						{canEdit}
						busy={repurposingReferenceKey}
						{loading}
						entries={postEntries}
						hasMore={Boolean(overview.content_next_cursor)}
						{loadingMore}
						onmore={loadMoreContent}
						onrepurpose={repurposeContent}
						formatValue={formatCompactCount}
						footer={externalPosts}
					/>
					<Networks
						daily={Boolean(dailyReport)}
						filtered={queryAccountIDs.length > 0}
						performance={overview.performance ?? []}
						{accounts}
						values={accountValues}
						{measure}
						{measureLabel}
						onselect={(id) => selectAccounts([id])}
						formatValue={formatCompactCount}
					/>
				</div>
			{:else}
				<div class="flex justify-center">{@render externalPosts()}</div>
			{/if}

			{#if scopedAccounts.length > 0 && (dailyReport || hasMeasurements)}
				<div class="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
					{#if overview.last_synced_at && Date.parse(overview.last_synced_at) > 0}
						<span>
							{m.common_last_updated({
								date: formatDateTime(overview.last_synced_at, timezone)
							})}
						</span>
					{/if}
					<Button
						variant="ghost"
						size="sm"
						onclick={refreshAnalytics}
						disabled={analyticsAllDisabled}
						aria-busy={refreshing}
						aria-disabled={refreshing || undefined}
						data-testid="analytics-refresh"
					>
						<ThemeIcon
							role="refresh"
							class={refreshing ? 'size-3.5 animate-spin motion-reduce:animate-none' : 'size-3.5'}
						/>
						{refreshing ? m.analytics_refreshing() : m.analytics_refresh()}
					</Button>
				</div>
			{/if}
		</div>
	{/if}
</PageContainer>

<style>
	.pair {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 1rem;
	}
	/* Sections that hold one picture each sit in a frame, so their edges line up with the cards. */
	.pair :global(.panel),
	.frame :global(.panel) {
		display: flex;
		min-width: 0;
		flex-direction: column;
		border: 1px solid var(--border);
		border-radius: var(--radius-xl, 0.75rem);
		background: var(--card);
		padding: 1.25rem;
	}
	@container (min-width: 52rem) {
		.pair-two {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
	.results {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 2.5rem;
	}
	@container (min-width: 60rem) {
		.results {
			grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
			align-items: start;
			gap: 3.5rem;
		}
	}
</style>
