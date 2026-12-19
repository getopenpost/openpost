<script lang="ts">
	import { SvelteSet } from 'svelte/reactivity';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import AnalyticsDateRange from '#lib/components/analytics-date-range.svelte';
	import type { AnalyticsRangeDays } from '@openpost/query-catalog';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import AnalyticsExportDialog from '#lib/components/analytics-export-dialog.svelte';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import Disclosure from '#lib/components/disclosure.svelte';
	import {
		accountFeaturesQueryOptions,
		analyticsOverviewQueryOptions,
		analyticsQueryKeys,
		OpenPostQueryError
	} from '@openpost/query-catalog';
	import { createInfiniteQuery, createQuery } from '@tanstack/svelte-query';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { analyticsQueryAPI } from '#lib/query/analytics.ts';
	import { queryClient } from '#lib/query/client.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { featureQueryAPI } from '#lib/query/features.ts';
	import { sidebarPreferences } from '#lib/stores/sidebar-preferences.svelte.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Select from '@openpost/ui/components/select';
	import * as Popover from '@openpost/ui/components/popover';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import { chartRange, performanceChart, type ChartMetric } from '#lib/analytics-chart.ts';
	import AnalyticsChartShare from '#lib/components/analytics-chart-share.svelte';
	import AnalyticsPerformanceChart from '#lib/components/analytics-performance-chart.svelte';
	import AnalyticsNetworkProfile from '#lib/components/analytics-network-profile.svelte';
	import { StatCard } from '@openpost/ui/components/dither';
	import SocialSetControl from '#lib/components/social-set-control.svelte';
	import AnalyticsAccountPerformance from '#lib/components/analytics-account-performance.svelte';
	import AnalyticsPostHighlights from '#lib/components/analytics-post-highlights.svelte';
	import AnalyticsAccountComposition from '#lib/components/analytics-account-composition.svelte';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import SectionHeading from '#lib/components/section-heading.svelte';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { analyticsMetricLabel } from '#lib/analytics-metric-label.ts';
	import { postReference } from '#lib/scratchpad/save-reference.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { referenceSaver } from '#lib/scratchpad/client.ts';
	import { showToast } from '#lib/toast.ts';

	import {
		formatSocialAccountLabel,
		formatSocialAccountName,
		getPlatformName
	} from '#lib/utils.ts';

	import {
		appendAnalyticsContentPage,
		hasEngagementMeasurement,
		insightHasRanking,
		type AnalyticsSortMode
	} from '@openpost/query-catalog';
	import { allFeatureEffectiveDisabled, collectiveDisabledReason } from '#lib/feature-disabled.ts';

	type AnalyticsOverview = components['schemas']['Overview'];
	type AnalyticsAccount = components['schemas']['AccountOverview'];
	type AnalyticsContent = components['schemas']['ContentOverview'];
	type AnalyticsInsight = components['schemas']['Insight'];
	type MetricSummary = components['schemas']['MetricSummary'];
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
	let chartMetric = $state<ChartMetric>('visibility');
	let sortMode = $state<AnalyticsSortMode>('visibility');
	let expandedContentID = $state('');
	let refreshing = $state(false);
	let warningsOpen = $state(false);
	let exportOpen = $state(false);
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
	const overview = $derived(combineAnalyticsPages(analyticsQuery.data?.pages ?? []));
	const accounts = $derived(overview?.accounts ?? []);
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
			alias: account.inactive
				? `${accountName(account)} · ${m.settings_member_status_inactive()}`
				: undefined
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
	const exportMetrics = $derived(overview?.content_metric_keys ?? []);
	// An insight without a finding says nothing the reader can act on.
	const analyticsInsights = $derived((overview?.insights ?? []).filter(insightHasRanking));
	const selectedAccount = $derived(
		queryAccountIDs.length === 1
			? accounts.find((account) => account.id === queryAccountIDs[0])
			: undefined
	);
	const formatNumber = new Intl.NumberFormat(getLocaleTag(), {
		notation: 'compact',
		maximumFractionDigits: 1
	}).format;
	const chartDate = new Intl.DateTimeFormat(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		timeZone: 'UTC'
	});
	const chart = $derived(
		performanceChart(
			chartMetric,
			overview?.trends?.[chartMetric] ?? [],
			overview?.follower_series ?? [],
			scopedAccounts,
			(date) => chartDate.format(new Date(`${date}T00:00:00Z`)),
			chartMetric === 'followers' ? m.analytics_other_accounts() : m.analytics_other_networks()
		)
	);
	const chartDates = $derived(
		overview && chartRange(overview, rangeFrom, rangeTo, workspaceCtx.settings.timezone || 'UTC')
	);
	const chartPeriod = $derived(
		chartDates
			? `${chartDates.from}_${chartDates.to}`
			: rangeDays === 0
				? 'all-time'
				: `last-${rangeDays}-days`
	);
	const chartTitle = $derived(
		chartMetric === 'followers'
			? m.analytics_followers_over_time()
			: chartMetric === 'engagement'
				? m.analytics_daily_engagement()
				: m.analytics_visibility()
	);
	const accountsNeedingReconnect = $derived(
		accounts.filter(
			(account) =>
				(queryAccountIDs.length === 0 || queryAccountIDs.includes(account.id)) &&
				(account.status === 'permission_required' ||
					(account.missing_account_scopes?.length ?? 0) > 0 ||
					(account.missing_content_scopes?.length ?? 0) > 0)
		)
	);
	const displayedSummary = $derived(overview?.summary ?? null);
	const destinationCount = $derived(overview?.content_total ?? 0);
	const hasMeasurements = $derived(
		scopedAccounts.some((account) => Boolean(account.last_synced_at)) ||
			contentItems.some((item) => Boolean(item.collected_at || item.last_synced_at))
	);
	const initialLoading = $derived(
		Boolean(currentWorkspaceID) &&
			!error &&
			((analyticsQuery.isPending && !analyticsQuery.data) || initialFeatureReadPending)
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
	const warningCount = $derived(
		accountsNeedingReconnect.length +
			Number(showAnalyticsDisabledNotice) +
			Number(Boolean(selectedAccount?.stale)) +
			Number(!hasMeasurements)
	);
	const summaryMetrics = $derived.by(() => {
		const summary = displayedSummary;
		if (!summary) return [];
		return [
			{
				key: 'followers',
				label: m.analytics_summary_followers(),
				metric: summary.followers,
				denominator: scopedAccounts.length,
				unit: 'account' as const
			},
			{
				key: 'engagement',
				label: m.analytics_summary_engagement(),
				metric: summary.engagement,
				denominator: destinationCount,
				unit: 'destination' as const
			},
			{
				key: 'visibility',
				label: m.analytics_visibility(),
				metric: summary.visibility ?? { value: 0, measured: 0 },
				denominator: destinationCount,
				unit: 'destination' as const
			},
			{
				key: 'reach',
				label: m.common_reach(),
				metric: summary.reach,
				denominator: destinationCount,
				unit: 'destination' as const
			}
		];
	});
	const comparedAccounts = $derived(
		(overview?.performance ?? []).filter((item) => item.platform !== 'youtube')
	);
	const missingVisibility = $derived(
		comparedAccounts.filter((item) => item.visibility.measured < item.published)
	);
	const hasYouTube = $derived(overview?.performance?.some((item) => item.platform === 'youtube'));
	const networkCount = $derived(new Set(comparedAccounts.map((item) => item.platform)).size);
	/**
	 * The network that led the selected metric, summed from Account performance
	 * so it agrees with the table's leader, when two or more networks were measured.
	 */
	const leaderSentence = $derived.by(() => {
		const totals = new Map<string, number>();
		for (const item of comparedAccounts) {
			const value =
				chartMetric === 'visibility'
					? item.visibility.measured > 0
						? item.visibility.value
						: undefined
					: chartMetric === 'engagement'
						? item.engagement.measured > 0
							? item.engagement.value
							: undefined
						: item.followers;
			if (value === undefined) continue;
			totals.set(item.platform, (totals.get(item.platform) ?? 0) + value);
		}
		const ranked = [...totals.entries()].toSorted((left, right) => right[1] - left[1]);
		const [first, second] = ranked;
		if (!first || !second || first[1] <= 0 || first[1] === second[1]) return '';
		const values = {
			network: getPlatformName(first[0]),
			value: formatNumber(first[1]),
			runnerUp: getPlatformName(second[0]),
			runnerUpValue: formatNumber(second[1])
		};
		return chartMetric === 'visibility'
			? m.analytics_leader_visibility(values)
			: chartMetric === 'engagement'
				? m.analytics_leader_engagement(values)
				: m.analytics_leader_followers(values);
	});
	const activeCoverageLine = $derived.by(() => {
		if (!displayedSummary) return '';
		if (chartMetric === 'followers') {
			return m.analytics_account_coverage({
				measured: displayedSummary.followers?.measured ?? 0,
				total: scopedAccounts.length
			});
		}

		const measured =
			chartMetric === 'visibility'
				? (displayedSummary.visibility?.measured ?? 0)
				: (displayedSummary.engagement?.measured ?? 0);

		const metricLabel =
			chartMetric === 'visibility' ? m.analytics_visibility() : m.analytics_summary_engagement();

		return m.analytics_metric_coverage({ metric: metricLabel, measured, total: destinationCount });
	});
	const summaryLine = $derived(
		[
			rangeLabel,
			chartMetric === 'followers' && activeCoverageLine
				? ''
				: scopedAccounts.length === 1
					? m.common_1_account()
					: m.analytics_account_total({ count: scopedAccounts.length }),
			overview?.publication_total === undefined
				? ''
				: overview.publication_total === 1
					? m.common_1_post()
					: m.calendar_day_posts_summary({ count: overview.publication_total }),
			activeCoverageLine
		]
			.filter(Boolean)
			.join(' · ')
	);
	function metricTrend(key: string): number[] | undefined {
		const series =
			key === 'followers'
				? overview?.follower_series
				: key === 'visibility' || key === 'engagement'
					? overview?.trends?.[key]
					: undefined;
		const values = (series ?? []).map((point) => point.value);
		return values.length > 1 ? values : undefined;
	}
	function metricColor(key: string) {
		return key === 'followers' ? 'green' : key === 'engagement' ? 'purple' : 'ink';
	}
	const featuredSummaryMetrics = $derived(
		['visibility', 'engagement', 'followers'].flatMap((key) =>
			summaryMetrics.filter((item) => item.key === key)
		)
	);
	const secondarySummaryMetrics = $derived(
		summaryMetrics.filter((item) => item.key === 'reach' && item.metric.measured > 0)
	);
	const unavailableSummaryMetrics = $derived(
		summaryMetrics.filter((item) => item.metric.measured === 0)
	);
	/** An expanded row that a new page of results no longer contains stays closed. */
	const openContentID = $derived(
		expandedContentID &&
			(!analyticsQuery.data ||
				contentItems.some((item) => contentIdentity(item) === expandedContentID))
			? expandedContentID
			: ''
	);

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

	async function loadMoreContent() {
		if (!overview?.content_next_cursor || loadingMore) return;
		const result = await analyticsQuery.fetchNextPage();
		if (!result.isError) return;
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
		goto(url, { shallow: true, replace: true, state: page.state });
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
		const key = contentIdentity(item);
		if (!canEdit || !workspaceID || checkingFreshness.has(key)) return;
		const session = captureQueryMutationSession();
		checkingFreshness.add(key);
		try {
			const response = await client.POST('/analytics/repurpose/freshness', {
				body: { workspace_id: workspaceID, reference: item.reference }
			});
			if (!settleQueryMutationSession(session, response.response)) return;
			if (response.error || !response.data) throw new Error();
			await reconcileQueryMutation(queryClient, session, {
				invalidate: [{ queryKey: analyticsQueryKeys.all(workspaceID) }]
			});
		} catch {
			if (currentWorkspaceID !== workspaceID || !queryMutationSessionIsCurrent(session)) return;
			toastTone = 'error';
			toastMessage = m.freshness_failed();
		} finally {
			checkingFreshness.delete(key);
		}
	}

	async function repurposeContent(item: AnalyticsContent) {
		return repurposeReference(item.reference, contentIdentity(item));
	}

	async function repurposeReference(
		reference: components['schemas']['ContentReference'],
		key = JSON.stringify(reference)
	) {
		if (!canEdit || !currentWorkspaceID || repurposingReferenceKey) return;
		const requestedWorkspaceID = currentWorkspaceID;
		repurposingReferenceKey = key;
		try {
			const response = await client.POST('/analytics/repurpose', {
				body: {
					workspace_id: requestedWorkspaceID,
					reference,
					range: { days: rangeDays, from: rangeFrom || undefined, to: rangeTo || undefined }
				}
			});
			if (response.error || !response.data) {
				throw new OpenPostQueryError(m.analytics_repurpose_failed(), {
					status: response.response.status,
					detail: response.error?.detail
				});
			}
			if (currentWorkspaceID !== requestedWorkspaceID) return;
			ui.setRepurposeHandoff(response.data);
			sidebarPreferences.requestComposer();
			await goto(resolve('/'));
		} catch (cause) {
			if (currentWorkspaceID !== requestedWorkspaceID) return;
			toastTone = 'error';
			toastMessage = toUserMessage(cause, m.analytics_repurpose_failed());
		} finally {
			repurposingReferenceKey = '';
		}
	}

	let savingInspirationID = $state('');

	/** Keeps the post as Scratchpad inspiration for a follow-up, beside Repurpose. */
	const saveReference = referenceSaver();
	async function saveInspiration(item: AnalyticsContent, id: string) {
		const requestedWorkspaceID = currentWorkspaceID;
		const body = postReference(requestedWorkspaceID, item);
		if (!canEdit || !body) return;
		savingInspirationID = id;
		try {
			const note = await saveReference(`analytics:${id}`, body);
			if (currentWorkspaceID !== requestedWorkspaceID) return;
			showToast(m.create_follow_saved(), 'success', {
				actionLabel: m.create_follow_view(),
				onAction: () => void goto(resolveAppPath(`/ideate#scratch-${note.id}`))
			});
		} catch (cause) {
			if (cause instanceof DOMException && cause.name === 'AbortError') return;
			if (currentWorkspaceID !== requestedWorkspaceID) return;
			toastTone = 'error';
			toastMessage = toUserMessage(cause, m.create_follow_failed());
		} finally {
			if (savingInspirationID === id) savingInspirationID = '';
		}
	}

	function formatDate(value: string) {
		return new Intl.DateTimeFormat(getLocaleTag(), {
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			timeZone: workspaceCtx.settings.timezone || 'UTC'
		}).format(new Date(value));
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

	function formatDateTime(value: string) {
		return new Intl.DateTimeFormat(getLocaleTag(), {
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
			timeZone: workspaceCtx.settings.timezone || 'UTC'
		}).format(new Date(value));
	}

	function accountName(account: Pick<AnalyticsAccount, 'username' | 'platform'>): string {
		return formatSocialAccountName(account.username, account.platform) || account.platform;
	}

	function accountLabel(account: Pick<AnalyticsAccount, 'username' | 'platform'>): string {
		return formatSocialAccountLabel(account.username, account.platform);
	}

	function renditionName(rendition: AnalyticsContent): string {
		return (
			formatSocialAccountName(rendition.username, rendition.platform) ||
			getPlatformName(rendition.platform)
		);
	}

	function metricValue(metric: MetricSummary) {
		return metric.measured > 0 ? formatNumber(metric.value) : '-';
	}

	function contentStatus(item: AnalyticsContent) {
		if (item.status === 'permission_required')
			return item.error_message || m.common_reconnect_required();
		if (item.status === 'unsupported') return item.error_message || m.common_not_available();
		if (item.status === 'rate_limited') return m.analytics_rate_limited();
		if (item.status === 'temporarily_unavailable')
			return item.error_message || m.analytics_collection_delayed();
		if (item.status === 'failed') return m.analytics_collection_failed();
		if (item.stale) {
			return item.next_sync_at
				? m.analytics_stale_retry({ date: formatDateTime(item.next_sync_at) })
				: m.analytics_stale();
		}
		if (!item.last_synced_at) return m.analytics_no_measurement();
		return '';
	}

	function semanticMetricValue(item: AnalyticsContent, key: string, value: number) {
		const unit = item.measurements?.[key]?.metadata.unit ?? item.metric_metadata?.[key]?.unit;
		if (unit === 'basis_points') {
			return new Intl.NumberFormat(getLocaleTag(), {
				style: 'percent',
				minimumFractionDigits: 0,
				maximumFractionDigits: 2
			}).format(value / 10_000);
		}
		if (unit === 'milliseconds') {
			const seconds = value / 1000;
			if (seconds < 60) return `${formatNumber(seconds)}s`;
			return `${formatNumber(seconds / 60)} min`;
		}
		return formatNumber(value);
	}

	function metricEvidence(item: AnalyticsContent) {
		return Object.entries(item.metrics).map(([key, value]) => {
			const measurement = item.measurements?.[key];
			return {
				key,
				label: analyticsMetricLabel(key),
				value: semanticMetricValue(item, key, value),
				metadata: measurement?.metadata ?? item.metric_metadata?.[key],
				collectedAt: measurement?.collected_at ?? item.collected_at,
				availability: measurement?.availability ?? 'available'
			};
		});
	}

	function aggregationLabel(aggregation: string | undefined) {
		switch (aggregation) {
			case 'current_snapshot':
				return m.analytics_evidence_current_snapshot();
			case 'lifetime_total':
				return m.analytics_evidence_lifetime_total();
			case 'reporting_period_total':
				return m.analytics_evidence_reporting_period_total();
			case 'reporting_period_average':
				return m.analytics_evidence_reporting_period_average();
			default:
				return m.analytics_evidence_unavailable();
		}
	}

	function availabilityLabel(availability: string) {
		switch (availability) {
			case 'available':
				return m.analytics_evidence_available();
			case 'pending':
				return m.common_pending();
			case 'insufficient_data':
				return m.analytics_evidence_insufficient();
			default:
				return m.analytics_evidence_unavailable();
		}
	}

	function metricCaveat(aggregation: string | undefined) {
		if (aggregation === 'lifetime_total') return m.analytics_insight_lifetime_caveat();
		if (aggregation === 'reporting_period_total' || aggregation === 'reporting_period_average')
			return m.analytics_insight_reporting_period_caveat();
		return '';
	}

	function contentIdentity(item: AnalyticsContent) {
		return `openpost:${item.reference.rendition_id ?? ''}`;
	}

	function contentLabel(item: Pick<AnalyticsContent, 'title' | 'excerpt'>) {
		return item.title || item.excerpt || m.common_untitled_post();
	}

	function insightTitle(insight: AnalyticsInsight) {
		switch (insight.kind) {
			case 'most_engagement_actions':
				return m.analytics_insight_most_engagement();
			case 'strongest_measured_destination':
				return m.analytics_insight_top_destination();
			default:
				return m.analytics_insight_follower_decline();
		}
	}

	function insightBody(insight: AnalyticsInsight) {
		if (!insightHasRanking(insight)) {
			switch (insight.reason) {
				case 'low_sample':
					return insight.kind === 'strongest_measured_destination'
						? m.analytics_insight_insufficient_destinations()
						: m.analytics_insight_insufficient_low_sample();
				case 'incompatible_semantics':
					return m.analytics_insight_insufficient_incompatible();
				case 'no_decline':
					return m.analytics_insight_no_decline();
				default:
					return m.analytics_insight_insufficient_missing();
			}
		}
		if (insight.kind === 'follower_decline') {
			return m.analytics_insight_follower_decline_body({
				count: formatNumber(Math.abs(insight.value))
			});
		}
		if (insight.kind === 'strongest_measured_destination') {
			return m.analytics_insight_top_destination_body({
				engagement: formatNumber(insight.value)
			});
		}
		return m.analytics_insight_most_engagement_body({
			content: insight.content?.title || insight.content?.excerpt || m.common_untitled_post(),
			engagement: formatNumber(insight.value)
		});
	}

	function insightAccountName(insight: AnalyticsInsight) {
		return (
			formatSocialAccountName(insight.username ?? '', insight.platform ?? '') ||
			getPlatformName(insight.platform ?? '')
		);
	}

	function insightIdentity(insight: AnalyticsInsight) {
		if (
			!insightHasRanking(insight) ||
			(insight.kind !== 'strongest_measured_destination' && insight.kind !== 'follower_decline')
		) {
			return undefined;
		}
		const account = accounts.find((candidate) => candidate.id === insight.account_id);
		return {
			name: account ? accountName(account) : insightAccountName(insight),
			platform: account?.platform ?? insight.platform ?? '',
			avatarUrl: account?.avatar_url
		};
	}

	function insightSample(insight: AnalyticsInsight) {
		return m.analytics_insight_sample({
			measured: insight.measured_count,
			total: insight.comparison_sample
		});
	}

	function insightCaveat(insight: AnalyticsInsight) {
		switch (insight.caveat) {
			case 'filtered_content_lifetime_totals':
				return m.analytics_insight_lifetime_caveat();
			case 'filtered_content_reporting_period_totals':
				return m.analytics_insight_reporting_period_caveat();
			case 'account_wide':
				return m.analytics_insight_account_wide_caveat();
			default:
				return '';
		}
	}

	function insightPeriod(insight: AnalyticsInsight) {
		const start = insight.period.measurement_start ?? insight.period.filter_start;
		const end = insight.period.measurement_end ?? insight.period.filter_end;
		return `${formatDate(start)} – ${formatDate(end)}`;
	}

	function insightPeriodLabel(insight: AnalyticsInsight) {
		return insight.period.aggregation === 'current_snapshot' ||
			insight.period.aggregation === 'reporting_period_total'
			? m.analytics_insight_period_label()
			: m.analytics_insight_content_range_label();
	}

	function insightMetricLabel(insight: AnalyticsInsight) {
		return insight.metric === 'followers'
			? m.analytics_summary_followers()
			: m.analytics_evidence_engagement_actions();
	}
</script>

{#snippet freshness(item: AnalyticsContent)}
	{@const label = item.freshness?.freshness}
	{@const checking = checkingFreshness.has(contentIdentity(item))}
	{#if canEdit && item.reference.publication_id && item.reference.rendition_id}
		<div role="status" class="mt-1 text-xs text-muted-foreground">
			{#if label}
				<span class="inline-flex items-center gap-1 font-medium text-foreground">
					<ThemeIcon role="calendar" class="size-3.5 shrink-0" />
					{label === 'time_sensitive'
						? m.freshness_time_sensitive()
						: label === 'evergreen'
							? m.freshness_evergreen()
							: label === 'historical'
								? m.freshness_historical()
								: m.freshness_uncertain()}
				</span>
				{#if label === 'time_sensitive' || label === 'uncertain'}
					<p>{m.freshness_review()}</p>
				{/if}
			{:else}
				<Button
					size="sm"
					variant="ghost"
					class="-ms-2"
					disabled={checking}
					onclick={() => checkFreshness(item)}
				>
					<ThemeIcon role="calendar" class="size-3.5" />
					{checking ? m.freshness_checking() : m.freshness_check()}
				</Button>
			{/if}
		</div>
	{/if}
{/snippet}

<!--
THESIS: Analytics leads with measured outcomes, then audience and account performance.
OWN-WORLD: It uses OpenPost's flat borders, compact controls, and provider marks.
STORY: Choose accounts and dates, compare outcomes, then inspect the source post.
FIRST VIEWPORT: Compact reporting controls lead directly into the outcome summary and chart.
FORM: Server-owned insights and content rows preserve source, period, sample, and provider context.
-->

<svelte:head>
	<title>{m.common_analytics()} · {appBranding.profile.display_name}</title>
</svelte:head>

<AnalyticsExportDialog
	bind:open={exportOpen}
	workspaceId={currentWorkspaceID}
	days={rangeDays}
	from={rangeFrom}
	to={rangeTo}
	{rangeLabel}
	accountIds={queryAccountIDs}
	accounts={filterAccounts}
	metrics={exportMetrics}
/>

{#snippet actions()}
	{#if accounts.length > 0}
		<div class="flex min-w-0 flex-1 flex-wrap items-center gap-2 sm:justify-end">
			<div class="min-w-0 basis-full sm:basis-auto">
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
			<div class="min-w-0 flex-1 sm:flex-none">
				<AnalyticsDateRange
					days={rangeDays}
					from={rangeFrom}
					to={rangeTo}
					onchange={setDateRange}
				/>
			</div>
			<Button
				variant="outline"
				size="icon-sm"
				class="hidden sm:inline-flex"
				aria-label={m.common_export()}
				disabled={!overview || filterAccounts.length === 0}
				onclick={() => (exportOpen = true)}
				data-testid="analytics-export"
			>
				<ThemeIcon role="download" class="size-4" />
			</Button>
			<Popover.Root bind:open={warningsOpen}>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="outline"
							size="icon-sm"
							aria-label={warningCount
								? `${m.analytics_warnings()}: ${warningCount}`
								: m.analytics_data_notes()}
							disabled={!overview || filterAccounts.length === 0}
							data-testid="analytics-warnings"
						>
							<ProtectedIcon icon={warningCount ? 'warning' : 'info'} class="size-4" />
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content
					align="end"
					collisionPadding={8}
					class="max-h-[min(32rem,var(--bits-popover-content-available-height))] w-[min(28rem,calc(100vw-1rem))] overflow-y-auto overscroll-contain"
					aria-label={m.analytics_data_notes()}
				>
					<div class="mb-3 flex items-center justify-between gap-2">
						<h2 class="text-sm font-semibold">{m.analytics_data_notes()}</h2>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={m.common_close()}
							onclick={() => (warningsOpen = false)}
							><ThemeIcon role="close" class="size-4" /></Button
						>
					</div>
					<div class="space-y-3">
						{#if showAnalyticsDisabledNotice}
							<div data-testid="analytics-disabled-notice">
								<InlineNotice
									tone="warning"
									class="flex-col items-start"
									message={m.analytics_feature_disabled_notice()}
								>
									{#snippet actions()}
										<Button
											href="/settings?tab=accounts"
											variant="outline"
											size="sm"
											data-testid="analytics-disabled-recovery"
											>{m.feature_disabled_open_details()}</Button
										>
									{/snippet}
									{#if analyticsReason}
										<p class="mt-1 text-xs leading-5" data-testid="analytics-disabled-reason">
											{analyticsReason}
										</p>
									{/if}
								</InlineNotice>
							</div>
						{/if}
						{#each accountsNeedingReconnect as account (account.id)}
							<InlineNotice
								tone="warning"
								class="flex-col items-start"
								message={`${accountLabel(account)}: ${account.error_message || m.common_reconnect_required()}`}
							>
								{#snippet actions()}
									<Button href="/settings?tab=accounts" variant="outline" size="sm"
										>{m.common_manage_accounts()}</Button
									>
								{/snippet}
							</InlineNotice>
						{/each}
						{#if selectedAccount?.stale}
							<InlineNotice
								tone="info"
								message={selectedAccount.next_sync_at
									? m.analytics_stale_retry({ date: formatDateTime(selectedAccount.next_sync_at) })
									: m.analytics_stale()}
							/>
						{/if}

						{#if !hasMeasurements}<InlineNotice
								tone="info"
								message={m.analytics_waiting_description()}
							/>{/if}
					</div>
					<div
						class="mt-3 space-y-2.5 border-t border-border pt-3 text-xs leading-5 text-muted-foreground"
					>
						{#if activeCoverageLine}
							<p class="font-medium text-foreground">{activeCoverageLine}</p>
						{/if}
						{#if unavailableSummaryMetrics.length}
							<p>
								{m.analytics_unavailable_metrics({
									metrics: unavailableSummaryMetrics.map((item) => item.label).join(', ')
								})}
							</p>
						{/if}
						{#if missingVisibility.length}
							<ul class="space-y-1.5">
								{#each missingVisibility as account (account.account_id)}
									<li class="flex items-center justify-between gap-2">
										<span class="min-w-0 truncate">
											<bdi>{formatSocialAccountLabel(account.username, account.platform)}</bdi>:
											{account.status === 'unsupported'
												? m.common_not_available()
												: account.status === 'permission_required'
													? m.common_reconnect_required()
													: account.status === 'rate_limited'
														? m.analytics_rate_limited()
														: account.status === 'failed'
															? m.analytics_collection_failed()
															: m.analytics_evidence_unavailable()}
										</span>
										{#if account.status === 'permission_required' || account.status === 'failed'}
											<Button
												href="/settings?tab=accounts"
												variant="ghost"
												size="xs"
												class="shrink-0">{m.common_manage_accounts()}</Button
											>
										{/if}
									</li>
								{/each}
							</ul>
						{/if}
					</div>
				</Popover.Content>
			</Popover.Root>

			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="outline"
							size="icon-sm"
							class="sm:hidden"
							aria-label={m.common_more_actions()}
						>
							<ThemeIcon role="more-horizontal" class="size-4" />
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content align="end" class="w-56">
					<DropdownMenu.Item
						class="min-h-11"
						disabled={!overview || filterAccounts.length === 0}
						onSelect={() => (exportOpen = true)}
					>
						<ThemeIcon role="download" class="size-4" />{m.common_export()}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						class="min-h-11"
						disabled={!overview || accounts.length === 0 || analyticsAllDisabled || refreshing}
						onSelect={() => void refreshAnalytics()}
					>
						<ThemeIcon role="refresh" class="size-4" />{m.analytics_refresh()}
					</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu.Root>

			<Button
				variant="outline"
				size="icon-sm"
				class="hidden sm:inline-flex"
				onclick={refreshAnalytics}
				disabled={!overview || accounts.length === 0 || analyticsAllDisabled}
				aria-busy={refreshing}
				aria-disabled={refreshing || undefined}
				aria-label={refreshing ? m.analytics_refreshing() : m.analytics_refresh()}
				data-testid="analytics-refresh"
			>
				<ThemeIcon
					role="refresh"
					class={refreshing ? 'size-4 animate-spin motion-reduce:animate-none' : 'size-4'}
				/>
			</Button>
		</div>
	{/if}
{/snippet}

{#if toastMessage}
	<AppToast
		message={toastMessage}
		onDismiss={() => (toastMessage = '')}
		dismissLabel={m.common_dismiss()}
		tone={toastTone}
	/>
{/if}

<PageContainer
	title={m.common_analytics()}
	themeIconRole="analytics"
	{actions}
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
				<Button variant="outline" size="sm" onclick={() => void analyticsQuery.refetch()}>
					{m.common_retry()}
				</Button>
			{/snippet}
		</InlineNotice>
	{:else if accounts.length === 0}
		<EmptyState
			themeIconRole="users"
			title={m.analytics_no_accounts_title()}
			actionLabel={m.common_connect_an_account()}
			actionHref="/settings?tab=accounts"
			size="lg"
		/>
	{:else}
		<div class="space-y-6 transition-opacity" class:opacity-70={loading} aria-busy={loading}>
			{#if backgroundError}
				<InlineNotice tone="error" message={backgroundError}>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={retryReads}>{m.common_retry()}</Button>
					{/snippet}
				</InlineNotice>
			{/if}

			<div class="space-y-1" data-testid="analytics-summary">
				{#if hasYouTube}
					<p class="text-sm text-foreground">{m.analytics_youtube_separate()}</p>
				{/if}
				{#if leaderSentence}
					<p class="text-sm text-foreground" data-testid="analytics-leader">{leaderSentence}</p>
				{/if}
				<p class={leaderSentence ? 'text-xs text-muted-foreground' : 'text-sm text-foreground'}>
					{summaryLine}
				</p>
			</div>

			<section aria-label={m.common_analytics()}>
				<div
					class="grid grid-cols-2 gap-3 sm:grid-cols-3 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1"
					role="group"
					aria-label={m.analytics_chart_metric_label()}
				>
					{#each featuredSummaryMetrics as item (item.key)}
						{@const delta = item.metric.delta}
						<StatCard
							label={item.label}
							value={item.metric.measured > 0 ? formatNumber(item.metric.value) : '-'}
							{delta}
							deltaText={delta === undefined
								? undefined
								: `${delta > 0 ? '+' : delta < 0 ? '−' : ''}${formatNumber(Math.abs(delta))}`}
							deltaLabel={delta === undefined ? undefined : m.analytics_this_period()}
							trend={metricTrend(item.key)}
							color={metricColor(item.key)}
							pressed={chartMetric === item.key}
							onclick={() => (chartMetric = item.key as ChartMetric)}
							testId="analytics-tile-{item.key}"
						>
							{#snippet icon()}
								{#if item.key === 'followers'}
									<ThemeIcon role="users" />
								{:else if item.key === 'engagement'}
									<ThemeIcon role="favorite" />
								{:else}
									<ThemeIcon role="eye" />
								{/if}
							{/snippet}
						</StatCard>
					{/each}
				</div>
				{#if secondarySummaryMetrics.length}
					<p class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
						{#each secondarySummaryMetrics as item (item.key)}
							<span
								>{item.label}
								<strong class="font-medium text-foreground tabular-nums"
									>{metricValue(item.metric)}</strong
								></span
							>
						{/each}
					</p>
				{/if}
			</section>

			<section
				class="min-w-0 rounded-xl border border-border bg-card p-4 text-card-foreground sm:p-5"
				aria-labelledby="analytics-chart-heading"
			>
				<div class="mb-4">
					<div class="flex items-center justify-between gap-2">
						<SectionHeading level={2} size="section" id="analytics-chart-heading">
							{chartTitle}
						</SectionHeading>
						{#if chart && !analyticsQuery.isPlaceholderData}
							<AnalyticsChartShare
								{chart}
								title={chartTitle}
								range={chartDates ? formatDayRange(chartDates.from, chartDates.to) : rangeLabel}
								filename={`openpost-${chartMetric}-${chartPeriod}.png`}
								formatValue={formatNumber}
							/>
						{/if}
					</div>
					{#if chartMetric === 'visibility'}
						<p class="mt-1 text-sm text-muted-foreground">{m.analytics_visibility_help()}</p>
					{/if}
				</div>
				<figure class="min-w-0" data-testid="analytics-performance-chart">
					{#if chart}
						<AnalyticsPerformanceChart {chart} label={chartTitle} formatValue={formatNumber} />
					{:else}
						<p class="py-16 text-center text-sm text-muted-foreground">
							{m.analytics_no_daily_changes()}
						</p>
					{/if}
				</figure>
			</section>

			<div
				class="grid gap-6"
				class:lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]={networkCount >= 2}
			>
				<section
					class="flex min-w-0 flex-col rounded-xl border border-border bg-card p-4 sm:p-5"
					aria-labelledby="analytics-composition-heading"
				>
					<div class="mb-4">
						<SectionHeading level={2} size="section" id="analytics-composition-heading">
							{m.analytics_audience_by_network()}
						</SectionHeading>
					</div>
					<div class="flex flex-1 flex-col justify-center">
						<AnalyticsAccountComposition accounts={scopedAccounts} formatValue={formatNumber} />
					</div>
				</section>
				{#if networkCount >= 2}
					<section
						class="flex min-w-0 flex-col rounded-xl border border-border bg-card p-4 sm:p-5"
						aria-labelledby="analytics-network-heading"
					>
						<div class="mb-2">
							<SectionHeading level={2} size="section" id="analytics-network-heading">
								{m.analytics_network_profile_title()}
							</SectionHeading>
						</div>
						<div class="flex flex-1 flex-col justify-center">
							<AnalyticsNetworkProfile
								items={overview?.performance ?? []}
								formatValue={formatNumber}
							/>
						</div>
					</section>
				{/if}
			</div>

			<AnalyticsAccountPerformance
				items={overview?.performance ?? []}
				onselect={(id) => selectAccounts([id])}
				formatValue={formatNumber}
				defaultSort={chartMetric}
			/>
			<AnalyticsPostHighlights
				{freshness}
				{canEdit}
				items={overview?.highlights ?? []}
				busy={Boolean(repurposingReferenceKey)}
				onrepurpose={repurposeContent}
				formatValue={formatNumber}
			/>
			{#if analyticsInsights.length}
				<section
					class="rounded-xl border border-border"
					aria-labelledby="analytics-insights-heading"
				>
					<div class="border-b border-border px-4 py-3">
						<SectionHeading level={2} size="section" id="analytics-insights-heading">
							{m.analytics_insights_title()}
						</SectionHeading>
					</div>
					<div class="analytics-insights-grid grid gap-px overflow-hidden rounded-b-xl bg-border">
						{#each analyticsInsights as insight (insight.kind)}
							{@const identity = insightIdentity(insight)}
							<article
								class="min-w-0 bg-card p-4"
								data-testid={`analytics-insight-${insight.kind}`}
							>
								<p class="text-sm font-semibold">{insightTitle(insight)}</p>
								{#if identity}
									<SocialAccountIdentity
										class="mt-2"
										name={identity.name}
										platform={identity.platform}
										avatarUrl={identity.avatarUrl}
										detail={insightBody(insight)}
									/>
								{:else if insightHasRanking(insight) && insight.content}
									<p class="mt-2 text-xl font-semibold tabular-nums">
										{formatNumber(insight.value)}
									</p>
									{#if insight.content.reference.publication_id}
										<a
											href={resolve('/publications/[id]', {
												id: insight.content.reference.publication_id
											})}
											class="mt-1 line-clamp-2 text-sm leading-5 text-muted-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
											>{contentLabel(insight.content)}</a
										>
									{:else}<p class="mt-1 line-clamp-2 text-sm leading-5 text-muted-foreground">
											{contentLabel(insight.content)}
										</p>{/if}
								{:else}
									<p class="mt-2 text-sm leading-5 text-muted-foreground">
										{insightBody(insight)}
									</p>
								{/if}
								<Disclosure
									summary={m.analytics_evidence_details()}
									summaryClass="text-xs text-muted-foreground hover:text-foreground"
									class="mt-2 border-t border-border pt-1"
								>
									{#if insightHasRanking(insight)}
										<p class="pb-2 text-xs leading-5 text-muted-foreground">
											{insightBody(insight)}
										</p>
									{/if}
									<dl class="space-y-1 pb-2 text-xs leading-5 text-muted-foreground">
										<div class="flex flex-wrap gap-x-1">
											<dt>{m.analytics_evidence_availability()}:</dt>
											<dd>{availabilityLabel(insight.status)}</dd>
										</div>
										<div class="flex flex-wrap gap-x-1">
											<dt>{m.analytics_evidence_metric()}:</dt>
											<dd>{insightMetricLabel(insight)}</dd>
										</div>
										<div class="flex flex-wrap gap-x-1">
											<dt>{m.common_unit()}:</dt>
											<dd>{m.analytics_evidence_count()}</dd>
										</div>
										<div class="flex flex-wrap gap-x-1">
											<dt>{m.analytics_evidence_aggregation()}:</dt>
											<dd>{aggregationLabel(insight.period.aggregation)}</dd>
										</div>
										<div class="flex flex-wrap gap-x-1">
											<dt>{insightPeriodLabel(insight)}:</dt>
											<dd>{insightPeriod(insight)}</dd>
										</div>
										<div class="flex flex-wrap gap-x-1">
											<dt>{m.analytics_insight_sample_label()}:</dt>
											<dd>{insightSample(insight)}</dd>
										</div>
										<div class="flex flex-wrap gap-x-1">
											<dt>{m.analytics_evidence_collection()}:</dt>
											<dd>
												{insight.content?.collected_at
													? formatDateTime(insight.content.collected_at)
													: m.analytics_not_collected()}
											</dd>
										</div>
										{#if insight.destination_count !== undefined}
											<div class="flex flex-wrap gap-x-1">
												<dt>{m.analytics_insight_destinations_label()}:</dt>
												<dd>{insight.destination_count}</dd>
											</div>
										{/if}
									</dl>
									{#if insight.content}
										<div
											class="space-y-1 border-t border-border py-2 text-xs leading-5 text-muted-foreground"
										>
											<p class="flex items-center gap-2">
												<PlatformIcon
													platform={insight.content.platform}
													class="size-3.5 shrink-0"
												/>
												<span>{getPlatformName(insight.content.platform)}</span>
											</p>
										</div>
									{/if}
									{#if insightCaveat(insight)}
										<p class="border-t border-border py-2 text-xs leading-5 text-muted-foreground">
											{insightCaveat(insight)}
										</p>
									{/if}
								</Disclosure>
							</article>
						{/each}
					</div>
				</section>
			{/if}

			<section aria-labelledby="analytics-content-heading">
				<div class="mb-3 flex flex-wrap items-center justify-between gap-3">
					<div class="min-w-0">
						<SectionHeading level={2} size="section" id="analytics-content-heading">
							{m.analytics_content_title()}
						</SectionHeading>
					</div>
					<div class="flex min-w-0 shrink-0 flex-col gap-2 sm:flex-row sm:items-center">
						<Select.Root
							type="single"
							value={sortMode}
							onValueChange={(value) => (sortMode = value as AnalyticsSortMode)}
						>
							<Select.Trigger
								class="h-11 w-full sm:h-9 sm:w-44"
								aria-label={m.analytics_sort_label()}
							>
								{sortMode === 'visibility'
									? m.analytics_visibility()
									: sortMode === 'newest'
										? m.common_newest()
										: sortMode === 'views'
											? m.analytics_sort_views()
											: m.analytics_sort_engagement()}
							</Select.Trigger>
							<Select.Content>
								<Select.Item value="visibility">{m.analytics_visibility()}</Select.Item>
								<Select.Item value="engagement">{m.analytics_sort_engagement()}</Select.Item>
								<Select.Item value="views">{m.analytics_sort_views()}</Select.Item>
								<Select.Item value="newest">{m.common_newest()}</Select.Item>
							</Select.Content>
						</Select.Root>
					</div>
				</div>
				{#if contentItems.length === 0}
					<p class="border-y border-dashed border-border py-8 text-sm text-muted-foreground">
						{m.analytics_content_empty()}
					</p>
				{:else}
					<div class="overflow-hidden rounded-xl border border-border">
						<div
							data-testid="analytics-content-table-header"
							class="analytics-content-grid analytics-content-table-header hidden gap-3 border-b border-border bg-muted/30 px-3 py-2.5 text-xs font-medium text-muted-foreground"
							aria-hidden="true"
						>
							<span class="analytics-post">{m.common_post()}</span>
							<span class="analytics-destination">{m.common_destinations()}</span>
							<span class="analytics-engagement text-end">{m.analytics_summary_engagement()}</span>
							<span class="analytics-views text-end">{m.analytics_visibility()}</span>
							<span class="analytics-published hidden">{m.analytics_table_published()}</span>
							<span class="analytics-actions sr-only">{m.common_actions()}</span>
						</div>
						<div class="divide-y divide-border">
							{#each contentItems as item (contentIdentity(item))}
								{@const id = contentIdentity(item)}
								{@const expanded = openContentID === id}
								{@const itemEvidence = metricEvidence(item)}
								<article data-testid="analytics-content-row">
									<div class="analytics-content-grid grid min-w-0 gap-x-3 gap-y-2 px-3 py-3">
										<div class="analytics-post min-w-0 text-sm">
											{#if item.reference.publication_id}
												<a
													href={resolve('/publications/[id]', {
														id: item.reference.publication_id
													})}
													class="line-clamp-2 font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
													>{contentLabel(item)}</a
												>
											{:else}
												<p class="line-clamp-2 font-medium">{contentLabel(item)}</p>
											{/if}
											<p class="analytics-mobile-date mt-1 text-xs text-muted-foreground">
												{formatDate(item.published_at)}
											</p>
											{@render freshness(item)}
										</div>
										<div
											class="analytics-destination flex min-w-0 items-center gap-2 text-sm"
											data-testid="analytics-row-destinations"
										>
											<span
												class={item.platform === 'youtube'
													? 'flex shrink-0 items-center justify-center'
													: 'flex size-7 shrink-0 items-center justify-center rounded-full border border-border bg-background'}
											>
												{#if item.platform === 'youtube'}
													<span class="text-xs">YouTube</span>
												{:else}
													<PlatformIcon platform={item.platform} class="size-3.5" />
												{/if}
											</span>
											{#if item.platform !== 'youtube' || renditionName(item) !== 'YouTube'}
												<span class="min-w-0">
													<span class="block truncate text-xs">{renditionName(item)}</span>
												</span>
											{/if}
										</div>
										<div
											class="analytics-metric analytics-engagement flex items-baseline justify-between gap-2 text-sm"
										>
											<span class="analytics-row-label text-xs text-muted-foreground"
												>{m.analytics_summary_engagement()}</span
											>
											<span class="font-medium tabular-nums"
												>{hasEngagementMeasurement(item)
													? formatNumber(item.engagement)
													: '-'}</span
											>
										</div>
										<div
											class="analytics-metric analytics-views flex items-baseline justify-between gap-2 text-sm"
										>
											<span class="analytics-row-label text-xs text-muted-foreground"
												>{m.analytics_visibility()}</span
											>
											<span class="font-medium tabular-nums"
												>{item.visibility ? formatNumber(item.visibility.value) : '-'}</span
											>
										</div>
										<div class="analytics-published hidden text-sm text-muted-foreground">
											<span class="analytics-row-label">{m.analytics_table_published()}: </span>
											{formatDate(item.published_at)}
										</div>
										<div
											class="analytics-actions flex w-full min-w-0 flex-wrap items-center justify-end gap-1"
										>
											{#if canEdit}
												<Button
													variant="ghost"
													size="sm"
													disabled={Boolean(repurposingReferenceKey)}
													onclick={() => repurposeContent(item)}
													data-testid={`analytics-repurpose-${id}`}
												>
													{repurposingReferenceKey === id
														? m.analytics_repurposing()
														: m.analytics_repurpose()}
												</Button>
												{#if postReference(currentWorkspaceID, item)}
													<Button
														variant="ghost"
														size="sm"
														disabled={savingInspirationID === id}
														onclick={() => saveInspiration(item, id)}
														data-testid={`analytics-save-inspiration-${id}`}
													>
														{savingInspirationID === id
															? m.common_saving()
															: m.scratchpad_save_inspiration()}
													</Button>
												{/if}
											{/if}
											<Button
												variant="ghost"
												size="icon-sm"
												aria-label={expanded
													? m.analytics_hide_details()
													: m.analytics_show_details()}
												aria-expanded={expanded}
												aria-controls={`analytics-content-${id.replace(':', '-')}`}
												onclick={() => (expandedContentID = expanded ? '' : id)}
												data-testid={`analytics-details-${id}`}
											>
												<ThemeIcon
													role="chevron-down"
													class={`size-4 transition-transform motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}
												/>
											</Button>
										</div>
									</div>
									{#if expanded}
										<div
											id={`analytics-content-${id.replace(':', '-')}`}
											class="border-t border-border bg-muted/20 px-4 py-3"
										>
											{#if itemEvidence.length}
												<dl class="grid grid-cols-2 gap-3 sm:grid-cols-4">
													{#each itemEvidence as metric (metric.key)}
														{@const caveat =
															metric.availability !== 'available'
																? availabilityLabel(metric.availability)
																: metricCaveat(metric.metadata?.aggregation)}
														<div
															class="rounded-lg border border-border/70 bg-background/70 px-3 py-2"
														>
															<dt class="flex items-center gap-1 text-xs text-muted-foreground">
																<span class="truncate">{metric.label}</span>
																{#if caveat}
																	<Tip label={caveat}>
																		{#snippet trigger(tipProps)}
																			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
																			<span {...tipProps} tabindex="0" class="inline-flex shrink-0">
																				<ProtectedIcon icon="info" class="size-3.5" />
																			</span>
																		{/snippet}
																	</Tip>
																{/if}
															</dt>
															<dd class="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
																{metric.value}
															</dd>
														</div>
													{/each}
												</dl>
											{:else if item.metric_availability !== 'available'}
												<p class="py-1 text-xs text-muted-foreground">
													{availabilityLabel(item.metric_availability)}
												</p>
											{/if}
											<div
												class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3 text-xs text-muted-foreground"
											>
												<span
													>{m.analytics_collected_at({
														date: item.collected_at
															? formatDateTime(item.collected_at)
															: m.analytics_not_collected()
													})}</span
												>
												{#if contentStatus(item)}<span>{contentStatus(item)}</span>{/if}
												{#if item.external_url}
													<Button
														href={item.external_url}
														target="_blank"
														rel="noreferrer"
														variant="ghost"
														size="sm"
													>
														{m.analytics_open_native()}<ThemeIcon
															role="external-link"
															class="size-3.5"
														/>
													</Button>
												{/if}
											</div>
										</div>
									{/if}
								</article>
							{/each}
						</div>
					</div>
					<div class="mt-4 flex flex-wrap items-center justify-between gap-3">
						<div class="text-xs leading-5 text-muted-foreground">
							<p>
								{m.analytics_results_range_stored({
									shown: contentItems.length,
									total: overview?.content_total ?? contentItems.length
								})}
							</p>
						</div>
						{#if overview?.content_next_cursor}
							<Button variant="outline" onclick={loadMoreContent} disabled={loadingMore}>
								{loadingMore ? m.analytics_loading_more() : m.analytics_load_more()}
							</Button>
						{/if}
					</div>
				{/if}
			</section>

			{#if overview?.last_synced_at && Date.parse(overview.last_synced_at) > 0}
				<p class="text-xs text-muted-foreground">
					{m.common_last_updated({ date: formatDateTime(overview.last_synced_at) })}
				</p>
			{/if}
		</div>
	{/if}
</PageContainer>

<style>
	.analytics-insights-grid {
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr));
	}

	.analytics-content-grid {
		grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
		grid-template-areas: 'post post' 'destination destination' 'engagement views' 'actions actions';
		align-items: center;
	}
	.analytics-post {
		grid-area: post;
	}
	.analytics-destination {
		grid-area: destination;
	}
	.analytics-engagement {
		grid-area: engagement;
	}
	.analytics-views {
		grid-area: views;
	}
	.analytics-published {
		grid-area: published;
	}
	.analytics-actions {
		grid-area: actions;
	}

	@container (min-width: 32rem) {
		.analytics-content-grid {
			grid-template-areas: 'post destination' 'engagement views' 'actions actions';
		}
	}

	@container (min-width: 52rem) {
		.analytics-content-grid {
			grid-template-columns: minmax(0, 1fr) 7rem 5.5rem 4rem 18rem;
			grid-template-areas: 'post destination engagement views actions';
		}
		.analytics-content-table-header {
			display: grid;
		}
		.analytics-metric {
			display: block;
			text-align: end;
		}
		.analytics-row-label {
			position: absolute;
			width: 1px;
			height: 1px;
			padding: 0;
			margin: -1px;
			overflow: hidden;
			clip: rect(0, 0, 0, 0);
			white-space: nowrap;
			border: 0;
		}
	}
	@container (min-width: 61rem) {
		.analytics-content-grid {
			grid-template-columns: minmax(0, 2fr) minmax(7rem, 1fr) 5.5rem 4rem 7rem 18rem;
			grid-template-areas: 'post destination engagement views published actions';
		}
		.analytics-mobile-date {
			display: none;
		}
		.analytics-published {
			display: block;
		}
	}
</style>
