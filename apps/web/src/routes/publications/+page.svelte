<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { resolve } from '$app/paths';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { publicationMasonry } from '#lib/publication-masonry.ts';
	import { publicationPreviewMedia } from '#lib/publication-preview.ts';
	import { getAuthenticatedMediaURL } from '#lib/media-url.ts';
	import MediaPreviewImage from '#lib/components/media-preview-image.svelte';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Label } from '@openpost/ui/components/label';
	import BatchScheduleDialog from '#lib/components/batch-schedule-dialog.svelte';
	import BatchReviewDialog from './batch-review-dialog.svelte';
	import { canSendForReview, reviewPostLabel } from './batch-review';
	import PublicationDraftGallery from '#lib/components/publication-draft-gallery.svelte';
	import PublicationViewSwitch from '#lib/components/publication-view-switch.svelte';
	import CopyButton from '#lib/components/copy-button.svelte';
	import Disclosure from '#lib/components/disclosure.svelte';
	import ListSearch from '#lib/components/list-search.svelte';
	import { goto } from '$app/navigation';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import type { ProtectedIconRole } from '@openpost/ui/themes/icons/index';
	import { page } from '$app/state';
	import { onDestroy, untrack } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import { client, type SocialAccount } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { isConfinedApprover } from '#lib/app-navigation.ts';
	import { auth, type AuthIdentityToken } from '#lib/stores/auth.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { publicationActivityOccurrence } from '#lib/publication-calendar.ts';
	import { accountCountLabel } from '#lib/calendar/account-count.ts';
	import { publicationView, isPublicationListTab } from '#lib/stores/publication-view.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Tabs, TabsList, TabsTrigger, TabsContent } from '@openpost/ui/components/tabs';
	import * as Tooltip from '@openpost/ui/components/tooltip';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PublicationDeliveryCard from '#lib/components/publication-delivery-card.svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { deliveryRecoveryAction } from '#lib/delivery-presentation.ts';
	import { buildDeliveryReport } from '#lib/delivery-report.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { createComposerPublicationClient } from '#lib/composer/publication-client.ts';
	import * as ContextMenu from '@openpost/ui/components/context-menu';
	import ObjectActionsMenu from '#lib/components/object-actions-menu.svelte';
	import ObjectMenuEntries from '#lib/components/object-menu-entries.svelte';
	import type { ObjectMenuEntry } from '#lib/components/object-menu-entries.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import PlanDraftDialog from '#lib/calendar/plan-draft-dialog.svelte';
	import type { PlannableDraft } from '#lib/calendar/draft-plan.ts';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { requestDestructiveAction } from '#lib/destructive-action.ts';
	import {
		copyPublicationLink,
		duplicatePublicationAsDraft
	} from '#lib/publications/post-actions.ts';
	import RepeatPostDialog from '#lib/workflows/repeat-post-dialog.svelte';
	import { publicationDeleteKind, publicationMenuEntries } from '#lib/publications/post-menu.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { publicationStatusLabel, publicationStatusTextClass } from '#lib/publication-status.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { dismissToast, showToast } from '#lib/toast.ts';
	import { formatSocialAccountName } from '#lib/utils.ts';
	import {
		createInfiniteQuery,
		createQueries,
		createQuery,
		type InfiniteData
	} from '@tanstack/svelte-query';
	import {
		activityPublicationsInfiniteQueryOptions,
		activityPublicationsQueryOptions,
		failedJobsInfiniteQueryOptions,
		openPostQueryKeys,
		seedPublicationDetail,
		workspaceAccountsQueryOptions,
		type ActivityPublicationBucket
	} from '@openpost/query-catalog';
	import type { QueryPageResult } from '@openpost/query-catalog';
	import { queryAPI } from '#lib/query/api.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { QueryProjectionTracker } from '#lib/query/projection.ts';
	import {
		PublicationOperationScope,
		type PublicationOperation
	} from './publication-operation-scope';

	type Publication = components['schemas']['PublicationResponse'];
	let repeatTarget = $state.raw<Publication | null>(null);
	type ActivityDestination = NonNullable<Publication['renditions']>[number];
	type ActivityTab = 'scheduled' | 'published' | 'failed' | 'drafts';
	type ActivityPageState = { total: number; nextCursor: string };
	type ActivityItem = {
		publication: Publication;
		id: string;
		publication_id: string;
		href: string;
		content: string;
		status: string;
		scheduled_at?: string;
		actual_run_at?: string;
		created_at: string;
		isThread: boolean;
		postCount: number;
		destinations: ActivityDestination[];
	};

	type JobLog = {
		id: string;
		type: string;
		status: string;
		publication_id?: string;
		payload?: string;
		run_at: string;
		last_error?: string;
	};

	let selecting = $state(false);
	let selectedIds = $state<string[]>([]);
	$effect(() => {
		void [currentWorkspaceID, activeTab];
		untrack(() => {
			selectedIds = [];
			selecting = false;
		});
	});
	let accounts = $state.raw<SocialAccount[]>([]);
	let retryingDestination = $state('');
	let retryingGroup = $state('');
	let successMessage = $state('');
	let hasLoaded = $state(false);
	let error = $state('');
	let queryError = $state('');
	let searchQuery = $state('');
	let dataWorkspaceID = $state('');
	let dataActivityBucket = $state<ActivityPublicationBucket | ''>('');
	let dataSearch = $state('');
	let dataRequestSequence = 0;
	let destinationActionSequence = 0;
	const failureDismissalToastIDs = new Set<string | number>();
	const missingRowMedia = new SvelteSet<string>();
	const inventoryView = $derived(page.url.searchParams.get('view') === 'grid' ? 'grid' : 'list');
	const requestedTab = page.url.searchParams.get('tab');
	const requestedTabIsExplicit = $derived(isPublicationListTab(page.url.searchParams.get('tab')));
	// In the order Posts looks for something to open on.
	const listTabs = ['scheduled', 'drafts', 'failed', 'published'] as const;
	let activeTab = $state<ActivityTab>(
		isPublicationListTab(requestedTab) ? requestedTab : publicationView.listTab
	);
	$effect(() => {
		if (page.route.id !== '/publications') return;
		const tab = page.url.searchParams.get('tab');
		if (!isPublicationListTab(tab)) {
			activeTab = landingTab ?? untrack(() => publicationView.listTab);
			return;
		}
		activeTab = tab;
		publicationView.rememberListTab(tab);
	});
	// Someone who picked a tab during this visit stays on it, even when it is empty.
	let tabChosen = $state(false);
	let landingTab = $state<ActivityTab>();
	function selectActivityTab(value: string) {
		if (!isPublicationListTab(value)) return;
		tabChosen = true;
		landingTab = undefined;
		activeTab = value;
		publicationView.rememberListTab(value);
		if (page.route.id !== '/publications') return;
		const url = new URL(page.url.href);
		if (value === 'scheduled') url.searchParams.delete('tab');
		else url.searchParams.set('tab', value);
		void goto(url, { replace: true, reset: false });
	}
	const publicationPageSize = 40;
	const jobPageSize = 50;
	const operationScope = new PublicationOperationScope<AuthIdentityToken | undefined>();
	type ActivityOperation = PublicationOperation<AuthIdentityToken | undefined>;

	const currentWorkspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const activeActivityBucket = $derived(activityBucketForTab(activeTab));
	const searchTerm = $derived(searchQuery.trim());
	const publicationsInfinite = createInfiniteQuery(() =>
		activityPublicationsInfiniteQueryOptions(queryAPI, currentWorkspaceID, activeActivityBucket, {
			limit: publicationPageSize,
			search: searchTerm
		})
	);
	const failedJobsInfinite = createInfiniteQuery(() => ({
		...failedJobsInfiniteQueryOptions(queryAPI, currentWorkspaceID, { limit: jobPageSize }),
		enabled: Boolean(currentWorkspaceID && activeActivityBucket === 'failed')
	}));
	const tabCountQueries = createQueries(() => ({
		queries: listTabs.map((tab) =>
			activityPublicationsQueryOptions(queryAPI, currentWorkspaceID, activityBucketForTab(tab), {
				limit: 1
			})
		)
	}));
	const tabCounts = $derived(
		Object.fromEntries(
			listTabs.map((tab, index) => [tab, tabCountQueries[index]?.data?.total])
		) as Record<ActivityTab, number | undefined>
	);
	// Posts opens on the remembered tab. When that one is empty it opens on the first tab with
	// posts instead, so new work never looks lost. This is decided once per visit: the open
	// tab never changes under someone because its last post moved on.
	$effect(() => {
		if (landingTab || tabChosen || requestedTabIsExplicit || !currentWorkspaceID) return;
		const remembered = untrack(() => publicationView.listTab);
		if (tabCounts[remembered] === 0 && tabCountQueries.some((query) => query.isPending)) return;
		if (tabCounts[remembered] === undefined && !tabCountQueries.some((query) => query.isError))
			return;
		landingTab = tabCounts[remembered]
			? remembered
			: (listTabs.find((tab) => tabCounts[tab]) ?? remembered);
	});
	const landingPending = $derived(
		Boolean(currentWorkspaceID) && !landingTab && !tabChosen && !requestedTabIsExplicit
	);
	// Pages stay in the Query cache under the workspace+bucket+search key, so revisits
	// and tab switches reuse fetched pages instead of refetching page one.
	const posts = $derived.by(() => {
		const seen = new Set<string>();
		const items: ActivityItem[] = [];
		for (const page of publicationsInfinite.data?.pages ?? []) {
			for (const publication of page.items) {
				if (seen.has(publication.id)) continue;
				seen.add(publication.id);
				items.push(activityItem(publication));
			}
		}
		return items;
	});
	const scheduledPosts = $derived(
		posts
			.filter((post) => activityBucket(post) === 'scheduled')
			.toSorted((a, b) => timestamp(a.scheduled_at) - timestamp(b.scheduled_at))
	);
	const publishedPosts = $derived(
		posts
			.filter((post) => activityBucket(post) === 'published')
			.toSorted(
				(a, b) =>
					timestamp(b.actual_run_at || b.scheduled_at || b.created_at) -
					timestamp(a.actual_run_at || a.scheduled_at || a.created_at)
			)
	);
	const failedPosts = $derived(
		posts
			.filter((post) => activityBucket(post) === 'failed')
			.toSorted((a, b) => timestamp(b.created_at) - timestamp(a.created_at))
	);
	const failureGroups = $derived.by(() => {
		const groups = new SvelteMap<
			string,
			{
				key: string;
				label: string;
				postIDs: SvelteSet<string>;
				items: { post: ActivityItem; destination: ActivityDestination }[];
				samplePost: ActivityItem;
				sampleDestination: ActivityDestination;
			}
		>();
		for (const post of failedPosts) {
			for (const destination of post.destinations.filter((item) =>
				['retry', 'manual_resolution'].includes(deliveryRecoveryAction(item.delivery, item.status))
			)) {
				const recovery = deliveryRecoveryAction(destination.delivery, destination.status);
				// A post that needs editing is its own recovery unit; transient and
				// review failures group by account and cause across posts.
				const scope = failureNeedsEdit(destination) ? `edit:${post.id}` : 'all';
				const key = `${destination.social_account_id}:${recovery}:${scope}:${destination.delivery?.error_code || destination.delivery?.error_kind || 'failed'}`;
				const group = groups.get(key) ?? {
					key,
					label: destinationName(destination),
					postIDs: new SvelteSet<string>(),
					items: [],
					samplePost: post,
					sampleDestination: destination
				};
				group.postIDs.add(post.id);
				group.items.push({ post, destination });
				groups.set(key, group);
			}
		}
		const priority = new Map([
			['manual_resolution', 0],
			['retry', 1]
		]);
		return [...groups.values()].toSorted(
			(left, right) =>
				(priority.get(
					deliveryRecoveryAction(left.sampleDestination.delivery, left.sampleDestination.status)
				) ?? 2) -
				(priority.get(
					deliveryRecoveryAction(right.sampleDestination.delivery, right.sampleDestination.status)
				) ?? 2)
		);
	});
	const drafts = $derived(
		posts
			.filter((post) => activityBucket(post) === 'draft')
			.toSorted((a, b) => timestamp(b.created_at) - timestamp(a.created_at))
	);
	const selectedDrafts = $derived(
		selectedIds.flatMap((id) => drafts.find((post) => post.id === id) ?? [])
	);
	const reviewPosts = $derived(
		selectedDrafts
			.filter((post) => canSendForReview(post.publication))
			.map((post) => ({
				id: post.id,
				revision: post.publication.revision,
				label: reviewPostLabel(post.publication.title, post.content)
			}))
	);
	const activePosts = $derived(
		activeTab === 'scheduled'
			? scheduledPosts
			: activeTab === 'published'
				? publishedPosts
				: activeTab === 'failed'
					? failedPosts
					: drafts
	);
	const failedJobs = $derived<JobLog[]>(
		(failedJobsInfinite.data?.pages ?? []).flatMap((page) => page.items)
	);
	const publicationPage = $derived<ActivityPageState>({
		total: publicationsInfinite.data?.pages[0]?.total ?? 0,
		nextCursor: publicationsInfinite.data?.pages.at(-1)?.nextCursor ?? ''
	});
	const failedJobsPage = $derived<ActivityPageState>({
		total: failedJobsInfinite.data?.pages[0]?.total ?? 0,
		nextCursor: failedJobsInfinite.data?.pages.at(-1)?.nextCursor ?? ''
	});
	// A confined client cannot read the workspace's connected accounts.
	const accountsQuery = createQuery(() => {
		const options = workspaceAccountsQueryOptions(queryAPI, currentWorkspaceID);
		return isConfinedApprover(workspaceCtx.currentWorkspace)
			? { ...options, enabled: false }
			: options;
	});
	// Derived from isFetching: true during background refetches too. Never pass
	// this to PageContainer `loading` (use `initialLoading`); it would flash the
	// skeleton over cached content on every refresh.
	const loading = $derived(
		(publicationsInfinite.isFetching && !publicationsInfinite.isFetchingNextPage) ||
			accountsQuery.isFetching ||
			(activeActivityBucket === 'failed' &&
				failedJobsInfinite.isFetching &&
				!failedJobsInfinite.isFetchingNextPage)
	);

	const visibleError = $derived(error || queryError);
	const initialQueriesSettled = $derived(
		!publicationsInfinite.isPending &&
			!accountsQuery.isPending &&
			(activeActivityBucket !== 'failed' || !failedJobsInfinite.isPending)
	);
	const currentViewLoaded = $derived(
		hasLoaded &&
			dataWorkspaceID === currentWorkspaceID &&
			dataActivityBucket === activeActivityBucket &&
			dataSearch === searchTerm &&
			initialQueriesSettled
	);
	const initialLoading = $derived(
		!visibleError &&
			(landingPending || (!currentViewLoaded && (loading || Boolean(currentWorkspaceID))))
	);
	// Queries pause instead of erroring when the device is offline. Surface the
	// waiting state in the page copy so a cold offline load does not look stuck.
	const offlinePaused = $derived(
		(publicationsInfinite.fetchStatus === 'paused' || accountsQuery.fetchStatus === 'paused') &&
			!currentViewLoaded &&
			!visibleError
	);
	const accountsProjection = new QueryProjectionTracker();

	$effect(() => {
		const workspaceId = currentWorkspaceID;
		const activityBucket = activeActivityBucket;
		if (
			dataWorkspaceID === workspaceId &&
			dataActivityBucket === activityBucket &&
			dataSearch === searchTerm
		)
			return;
		untrack(() => {
			dismissFailureDismissalToasts();
			operationScope.supersedeView();
			destinationActionSequence += 1;
			retryingDestination = '';
			dataRequestSequence++;
			const workspaceChanged = dataWorkspaceID !== workspaceId;
			dataWorkspaceID = workspaceId;
			dataActivityBucket = activityBucket;
			dataSearch = searchTerm;
			hasLoaded = false;
			error = '';
			queryError = '';
			successMessage = '';
			if (workspaceChanged) {
				accounts = [];
				tabChosen = false;
				landingTab = undefined;
			}
		});
	});

	$effect(() => {
		// Infinite pages are keyed by workspace+bucket, so arriving data always
		// belongs to the current view. Mark loaded once the first page lands.
		if (publicationsInfinite.data && !hasLoaded) {
			untrack(() => {
				hasLoaded = true;
			});
		}
	});

	$effect(() => {
		const data = accountsQuery.data;
		if (!accountsProjection.shouldProject(data, currentWorkspaceID)) return;
		untrack(() => {
			accounts = data;
		});
	});

	$effect(() => {
		if (publicationsInfinite.isError) {
			queryError = m.activity_failed_posts();
			return;
		}
		if (!initialQueriesSettled) {
			queryError = '';
			return;
		}
		if (activeActivityBucket === 'failed' && failedJobsInfinite.isError) {
			queryError = m.activity_failed_jobs();
			return;
		}
		if (accountsQuery.isError) {
			if (!accountsQuery.data) accounts = [];
			queryError = m.activity_failed_accounts();
			return;
		}
		queryError = '';
	});

	async function loadData() {
		dataRequestSequence++;
		error = '';
		queryError = '';
		await Promise.all([
			publicationsInfinite.refetch(),
			accountsQuery.refetch(),
			...(activeActivityBucket === 'failed' ? [failedJobsInfinite.refetch()] : [])
		]);
	}

	async function loadMorePublicationHistory() {
		if (
			!publicationsInfinite.hasNextPage ||
			publicationsInfinite.isFetchingNextPage ||
			publicationsInfinite.isPending
		)
			return;
		error = '';
		try {
			await publicationsInfinite.fetchNextPage();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : m.activity_failed_posts();
		}
	}

	async function loadMoreFailedJobs() {
		if (
			!failedJobsInfinite.hasNextPage ||
			failedJobsInfinite.isFetchingNextPage ||
			failedJobsInfinite.isPending
		)
			return;
		error = '';
		try {
			await failedJobsInfinite.fetchNextPage();
		} catch (cause) {
			error = cause instanceof Error ? cause.message : m.activity_failed_jobs();
		}
	}

	function timestamp(value?: string) {
		return value ? new Date(value).getTime() : 0;
	}

	function formatDateTime(value?: string) {
		if (!value) return '';
		return new Date(value).toLocaleString(getLocaleTag(), {
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
			timeZone: workspaceCtx.settings.timezone || 'UTC'
		});
	}

	function postCountLabel(count: number) {
		return count === 1
			? m.activity_thread_post_one({ count })
			: m.calendar_day_posts_summary({ count });
	}

	function activityItem(publication: Publication): ActivityItem {
		const segments = publication.segments ?? [];
		const body =
			publication.source_text.trim() ||
			segments.find((segment) => segment.body.trim())?.body.trim() ||
			publication.title.trim() ||
			m.common_untitled_post();
		const title = publication.title.trim();
		const content =
			publication.status === 'published' && title && !body.startsWith(title)
				? `${title} · ${body}`
				: body;
		const isThread = publication.intent === 'thread' || segments.length > 1;
		return {
			publication,
			id: publication.id,
			publication_id: publication.id,
			href: `/publications/${encodeURIComponent(publication.id)}`,
			content,
			status: publication.status,
			scheduled_at: publication.scheduled_at,
			actual_run_at: publication.actual_run_at,
			created_at: publication.created_at,
			isThread,
			postCount: Math.max(1, segments.length),
			destinations: publication.renditions ?? []
		};
	}

	function postActionTitle(post: ActivityItem) {
		return post.isThread ? `${post.content} · ${postCountLabel(post.postCount)}` : post.content;
	}

	function truncate(value: string, max = 180) {
		return value.length > max ? `${value.slice(0, max).trim()}…` : value;
	}

	function failedJobHref(job: JobLog) {
		if (job.publication_id) {
			return `/publications/${encodeURIComponent(job.publication_id)}`;
		}
		if (!job.payload) return '';
		try {
			const payload = JSON.parse(job.payload);
			if (payload.publication_id) {
				return `/publications/${encodeURIComponent(payload.publication_id)}`;
			}
			return '';
		} catch {
			return '';
		}
	}

	function activityBucket(post: ActivityItem): ActivityPublicationBucket {
		switch (post.status) {
			case 'published':
				return 'published';
			case 'failed':
				return 'failed';
			case 'scheduled':
			case 'publishing':
				return 'scheduled';
			case 'ready':
				return post.scheduled_at ? 'scheduled' : 'draft';
			default:
				return 'draft';
		}
	}

	function activityBucketForTab(tab: ActivityTab): ActivityPublicationBucket {
		return tab === 'drafts' ? 'draft' : tab;
	}

	type StatusIcon =
		| { kind: 'theme'; role: ThemeIconRole }
		| { kind: 'protected'; role: ProtectedIconRole };

	function statusIcon(post: ActivityItem): StatusIcon {
		switch (post.status) {
			case 'scheduled':
				return { kind: 'theme', role: 'time' };
			case 'published':
				return { kind: 'protected', role: 'success' };
			case 'failed':
				return { kind: 'protected', role: 'error' };
			default:
				return { kind: 'theme', role: 'file' };
		}
	}

	function destinationAccount(destination: ActivityDestination) {
		return accounts.find((account) => account.id === destination.social_account_id);
	}

	function destinationName(destination: ActivityDestination) {
		const account = destinationAccount(destination);

		return (
			formatSocialAccountName(
				account?.account_username,
				account?.platform ?? destination.platform
			) ||
			account?.slug ||
			destination.platform
		);
	}

	function destinationState(destination: ActivityDestination) {
		return destination.delivery?.state || destination.status;
	}

	function deliverySummaryParts(post: ActivityItem): string[] {
		const destinations = post.destinations ?? [];
		const published = destinations.filter((destination) =>
			['success', 'published', 'live'].includes(destinationState(destination))
		).length;
		const failed = destinations.filter((destination) =>
			['failed', 'rejected', 'manual_resolution'].includes(destinationState(destination))
		).length;
		const parts: string[] = [];
		if (published > 0) parts.push(m.activity_delivery_published_count({ count: published }));
		if (failed > 0) parts.push(m.activity_delivery_failed_count({ count: failed }));
		return parts;
	}

	function statusBadgeLabel(post: ActivityItem): string {
		const label = publicationStatusLabel(post.status);
		const tabLabels = {
			scheduled: m.activity_tab_scheduled(),
			published: m.activity_tab_published(),
			failed: m.activity_tab_failed(),
			drafts: m.common_drafts()
		} satisfies Record<ActivityTab, string>;
		return label === tabLabels[activeTab] ? '' : label;
	}

	function failureNeedsEdit(destination: ActivityDestination) {
		return (
			deliveryRecoveryAction(destination.delivery, destination.status) === 'retry' &&
			(destination.error_action === 'edit' || destination.delivery?.error_kind === 'validation')
		);
	}

	function destinationActionLabel(destination: ActivityDestination) {
		switch (deliveryRecoveryAction(destination.delivery, destination.status)) {
			case 'retry':
				return failureNeedsEdit(destination)
					? m.publication_delivery_edit_retry()
					: m.publication_delivery_retry();
			case 'manual_resolution':
				return m.publication_delivery_review_destination();
			default:
				return '';
		}
	}

	function captureActivityOperation(
		workspaceId: string,
		activityBucket: ActivityPublicationBucket
	): ActivityOperation {
		return operationScope.capture(auth.captureIdentity(), workspaceId, activityBucket);
	}

	function activityActorIsCurrent(operation: ActivityOperation) {
		return operationScope.actorIsCurrent(operation, (identity) => auth.isIdentityCurrent(identity));
	}

	function activityViewIsCurrent(operation: ActivityOperation) {
		if (dataSearch !== searchTerm) return false;
		return operationScope.viewIsCurrent(operation, {
			workspaceId: currentWorkspaceID,
			viewKey: dataActivityBucket === activeActivityBucket ? dataActivityBucket : '',
			isIdentityCurrent: (identity) => auth.isIdentityCurrent(identity)
		});
	}

	function removePostFromCache(workspaceId: string, publicationId: string) {
		for (const bucket of ['scheduled', 'published', 'failed', 'draft'] as const) {
			const queryKey = openPostQueryKeys.publications.activity(workspaceId, bucket, {
				limit: publicationPageSize,
				cursor: ''
			});
			queryClient.setQueryData(
				queryKey,
				(cached: InfiniteData<QueryPageResult<Publication>> | undefined) => {
					if (!cached) return cached;
					return {
						...cached,
						pages: cached.pages.map((page, index) => ({
							...page,
							items: page.items.filter((item) => item.id !== publicationId),
							total: index === 0 ? Math.max(0, page.total - 1) : page.total
						}))
					};
				}
			);
		}

		void queryClient.invalidateQueries({
			queryKey: openPostQueryKeys.publications.activityRoot(workspaceId)
		});
	}

	function invalidateActivity(workspaceId: string, activities?: ActivityPublicationBucket[]) {
		ui.invalidatePublications(
			{ workspaceId, scopes: ['activity'], activities },
			{ immediate: true }
		);
	}

	function dismissFailureDismissalToasts() {
		for (const toastID of failureDismissalToastIDs) dismissToast(toastID);
		failureDismissalToastIDs.clear();
	}

	async function reconcileActivityPublication(
		operation: ActivityOperation,
		publicationId: string,
		activities?: ActivityPublicationBucket[]
	) {
		if (!activityActorIsCurrent(operation)) return false;
		const queryKey = openPostQueryKeys.publications.detail(operation.workspaceId, publicationId);
		await queryClient.cancelQueries({ queryKey, exact: true });
		if (!activityActorIsCurrent(operation)) return false;
		await queryClient.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
		if (!activityActorIsCurrent(operation)) return false;
		invalidateActivity(operation.workspaceId, activities);
		return true;
	}

	async function runDestinationAction(post: ActivityItem, destination: ActivityDestination) {
		const recovery = deliveryRecoveryAction(destination.delivery, destination.status);
		if (recovery === 'retry' && post.publication_id) {
			const workspaceId = currentWorkspaceID;
			const activityBucket = dataActivityBucket;
			if (!workspaceId || !activityBucket) return;
			const operation = captureActivityOperation(workspaceId, activityBucket);
			const actionSequence = ++destinationActionSequence;
			const key = `${post.id}:${destination.social_account_id}:${destination.target_key}`;
			retryingDestination = key;
			error = '';
			successMessage = '';
			try {
				const { error: retryError } = await client.POST(
					'/publications/{id}/renditions/{account_id}/retry',
					{
						params: {
							path: {
								id: post.publication_id,
								account_id: destination.social_account_id
							},
							query: { target_key: destination.target_key }
						}
					}
				);

				if (retryError) {
					throw new Error(retryError.detail || m.activity_delivery_failed());
				}

				if (
					!(await reconcileActivityPublication(operation, post.publication_id, [
						'failed',
						'scheduled'
					]))
				)
					return;

				if (actionSequence === destinationActionSequence && activityViewIsCurrent(operation)) {
					successMessage = m.activity_retry_queued();
					await loadData();
				}
			} catch (cause) {
				if (actionSequence === destinationActionSequence && activityViewIsCurrent(operation)) {
					error = toUserMessage(cause, m.activity_delivery_failed());
				}
			} finally {
				if (actionSequence === destinationActionSequence && activityViewIsCurrent(operation)) {
					retryingDestination = '';
				}
			}
			return;
		}
		if (recovery === 'manual_resolution') {
			await goto(
				resolveAppPath(`/settings?tab=accounts&account_id=${destination.social_account_id}`)
			);
			return;
		}
	}

	// Reused across clicks so a second tap cannot create a second draft.
	const editRetryKeys = new SvelteMap<string, string>();

	/** Validation failures cannot succeed on retry: open an editable copy in the composer. */
	async function editAndRetry(post: ActivityItem) {
		const workspaceId = currentWorkspaceID;
		if (!workspaceId) return;
		error = '';
		successMessage = '';
		let key = editRetryKeys.get(post.id);
		if (!key) {
			key = crypto.randomUUID();
			editRetryKeys.set(post.id, key);
		}
		const outcome = await duplicatePublicationAsDraft(post.publication, {
			idempotencyKey: key,
			failureMessage: m.publication_edit_retry_failed()
		});
		if (outcome.status === 'failed') {
			error = outcome.message;
			return;
		}
		if (outcome.status === 'created') {
			await goto(resolveAppPath(`/publications/${encodeURIComponent(outcome.draft.id)}`));
		}
	}

	const duplicateKeys = new SvelteMap<string, string>();
	let duplicatingId = $state('');
	let deleteTarget = $state.raw<Publication | null>(null);
	let deleteDialogOpen = $state(false);
	const canEditPosts = $derived(Boolean(workspaceCtx.currentWorkspace?.can_edit));
	const deleteTargetKind = $derived(
		deleteTarget ? publicationDeleteKind(deleteTarget, canEditPosts) : null
	);

	let planDialogOpen = $state(false);
	let draftToPlan = $state.raw<PlannableDraft | null>(null);
	// Planning needs this workspace's loaded timezone, as in the sidebar planner.
	const canPlanDrafts = $derived(
		canEditPosts &&
			Boolean(currentWorkspaceID) &&
			workspaceCtx.settingsWorkspaceID === currentWorkspaceID
	);
	const planTimeZone = $derived(
		workspaceCtx.settingsWorkspaceID === currentWorkspaceID
			? workspaceCtx.settings.timezone || 'UTC'
			: 'UTC'
	);

	$effect(() => {
		void currentWorkspaceID;
		planDialogOpen = false;
	});

	function planDraftEntry(publication: Publication): ObjectMenuEntry[] {
		if (!canPlanDrafts || publication.status !== 'draft') return [];
		return [
			{
				kind: 'item',
				id: 'plan',
				label: m.calendar_plan_draft_action(),
				icon: 'calendar',
				run: () => {
					draftToPlan = {
						id: publication.id,
						workspaceId: publication.workspace_id,
						revision: publication.revision,
						title: publication.title.trim() || m.common_untitled_post(),
						scheduledAt: publication.scheduled_at ?? ''
					};
					planDialogOpen = true;
				}
			}
		];
	}

	function postMenuEntries(post: ActivityItem) {
		return publicationMenuEntries(post.publication, {
			canEdit: canEditPosts,
			onOpen: () => void goto(resolveAppPath(post.href)),
			onRepeat: () => {
				repeatTarget = post.publication;
			},
			onDuplicate: () => void duplicatePost(post.publication),
			duplicating: duplicatingId === post.publication.id,
			onCopyLink: () => void copyPublicationLink(post.publication),
			onDelete: (event) => requestPostDelete(event, post.publication),
			extra: planDraftEntry(post.publication)
		});
	}

	async function duplicatePost(publication: Publication) {
		if (duplicatingId) return;
		const identity = auth.captureIdentity();
		let key = duplicateKeys.get(publication.id);
		if (!key) {
			key = crypto.randomUUID();
			duplicateKeys.set(publication.id, key);
		}
		duplicatingId = publication.id;
		try {
			const outcome = await duplicatePublicationAsDraft(publication, {
				idempotencyKey: key,
				isCurrent: () =>
					auth.isIdentityCurrent(identity) && currentWorkspaceID === publication.workspace_id
			});
			if (outcome.status === 'failed') {
				showToast(outcome.message, 'error');
			} else if (outcome.status === 'created') {
				duplicateKeys.delete(publication.id);
				const draftHref = resolveAppPath(`/publications/${encodeURIComponent(outcome.draft.id)}`);
				showToast(m.publication_draft_created(), 'success', {
					actionLabel: m.common_open_draft(),
					onAction: () => void goto(draftHref)
				});
			}
		} finally {
			duplicatingId = '';
		}
	}

	function requestPostDelete(event: MouseEvent, publication: Publication) {
		deleteTarget = publication;
		// Shift skips the confirmation for drafts, as in the day posts drawer.
		void requestDestructiveAction(
			{ shiftKey: event.shiftKey && publication.status === 'draft' },
			() => (deleteDialogOpen = true),
			deletePost
		);
	}

	async function deletePost(): Promise<DestructiveActionOutcome> {
		const target = deleteTarget;
		if (!target) return { ok: false };
		const kind = publicationDeleteKind(target, canEditPosts);
		try {
			await createComposerPublicationClient(target.workspace_id).delete(target.id, target.revision);
		} catch (cause) {
			return { ok: false, message: toUserMessage(cause, m.day_posts_delete_failed()) };
		}
		ui.invalidatePublications(
			{ workspaceId: target.workspace_id, scopes: ['activity', 'calendar', 'drafts'] },
			{ immediate: true }
		);
		deleteTarget = null;
		return {
			ok: true,
			successMessage: kind === 'remove' ? m.publication_remove_success() : m.common_post_deleted()
		};
	}

	async function runGroupAction(group: {
		items: { post: ActivityItem; destination: ActivityDestination }[];
		key: string;
	}) {
		const [first] = group.items;
		if (!first) return;
		if (failureNeedsEdit(first.destination)) {
			await editAndRetry(first.post);
			return;
		}
		retryingGroup = group.key;
		try {
			for (const item of group.items) await runDestinationAction(item.post, item.destination);
		} finally {
			retryingGroup = '';
		}
	}

	async function dismissFailedPost(post: ActivityItem) {
		if (!post.publication_id) return;
		const workspaceId = currentWorkspaceID;
		const activityBucket = dataActivityBucket;
		if (!workspaceId || !activityBucket) return;
		const operation = captureActivityOperation(workspaceId, activityBucket);
		error = '';
		const publicationID = post.publication_id;
		try {
			const response = await client.POST('/publications/{id}/failure-dismissal', {
				params: { path: { id: publicationID } }
			});
			if (response.error) {
				if (activityViewIsCurrent(operation)) {
					error = response.error.detail || m.activity_dismiss_failed_error();
				}
				return;
			}
			if (!(await reconcileActivityPublication(operation, publicationID, ['failed']))) return;
			if (!activityViewIsCurrent(operation)) return;
			removePostFromCache(operation.workspaceId, post.id);
			const toastID = showToast(m.activity_dismissed_failed(), 'success', {
				actionLabel: m.common_undo(),
				onAction: () => {
					failureDismissalToastIDs.delete(toastID);
					if (!activityViewIsCurrent(operation)) return;
					void (async () => {
						const restored = await client.DELETE('/publications/{id}/failure-dismissal', {
							params: { path: { id: publicationID } }
						});
						if (restored.error) {
							if (activityViewIsCurrent(operation)) {
								error = restored.error.detail || m.activity_dismiss_failed_error();
							}
							return;
						}
						if (!(await reconcileActivityPublication(operation, publicationID, ['failed']))) return;
						if (activityViewIsCurrent(operation)) await loadData();
					})();
				}
			});
			failureDismissalToastIDs.add(toastID);
		} catch {
			if (activityViewIsCurrent(operation)) error = m.activity_dismiss_failed_error();
		}
	}

	onDestroy(() => {
		dismissFailureDismissalToasts();
		dataRequestSequence += 1;
		destinationActionSequence += 1;
		operationScope.destroy();
	});
</script>

{#snippet deliveryDetails(post: ActivityItem, accountDestinations: ActivityDestination[])}
	{@const summaryParts = deliverySummaryParts(post)}
	{@const destinationStatuses = new Set(
		post.destinations?.map((destination) => destination.status)
	)}
	{#if post.destinations?.length && (post.status === 'failed' || destinationStatuses.has('failed') || destinationStatuses.size > 1 || post.destinations.length > accountDestinations.length)}
		<Disclosure
			summary={m.activity_delivery_details()}
			open={post.status === 'failed'}
			class="mt-1 rounded-lg"
			summaryClass="text-xs font-normal text-muted-foreground hover:text-foreground"
		>
			{#snippet summaryEnd()}
				{#if summaryParts.length}
					<span class="font-normal text-muted-foreground">{summaryParts.join(' · ')}</span>
				{/if}
			{/snippet}
			<div class="border-t border-border">
				{#if post.status === 'failed'}
					<div class="flex flex-wrap items-center justify-between gap-2 border-b py-2">
						<div class="ms-auto flex items-center gap-1">
							<CopyButton
								variant="ghost"
								size="sm"
								class="h-8 text-xs"
								value={buildDeliveryReport(post, destinationName)}
								scopeKey={`${workspaceCtx.currentWorkspace?.id}:${post.id}`}
								label={m.activity_copy_report()}
								successLabel={m.activity_report_copied()}
								errorMessage={m.activity_report_copy_failed()}
								fallbackLabel={m.activity_copy_report()}
							/>
							<Button
								variant="ghost"
								size="sm"
								class="h-8 text-xs"
								onclick={() => dismissFailedPost(post)}
							>
								{m.common_dismiss()}
							</Button>
						</div>
					</div>
				{/if}
				<div class="divide-y divide-border/70">
					{#each post.destinations as destination (destination.id)}
						<PublicationDeliveryCard
							rendition={destination}
							destinationLabel={destinationName(destination)}
							accountAvatarUrl={destinationAccount(destination)?.account_avatar_url}
							variant="compact"
						/>
					{/each}
				</div>
			</div>
		</Disclosure>
	{/if}
{/snippet}

{#snippet destinationMarks(
	post: ActivityItem,
	accountDestinations: ActivityDestination[],
	placement: 'row' | 'meta' = 'row'
)}
	{#if post.destinations?.length}
		<span
			class={[
				'shrink-0 items-center gap-1',
				placement === 'row' ? 'hidden sm:flex' : 'flex sm:hidden'
			]}
		>
			<span class="sr-only">{accountCountLabel(accountDestinations.length)}</span>
			<span class="flex items-center -space-x-1.5" aria-hidden="true">
				{#each accountDestinations.slice(0, 4) as destination (destination.social_account_id)}
					{@const account = destinationAccount(destination)}
					<Tip label={destinationName(destination)}>
						{#snippet trigger(tipProps)}
							<span {...tipProps} tabindex="-1" class="rounded-full ring-2 ring-background">
								<SocialAccountAvatar
									name={destinationName(destination)}
									platform={destination.platform}
									avatarUrl={account?.account_avatar_url}
									size="sm"
								/>
							</span>
						{/snippet}
					</Tip>
				{/each}
				{#if accountDestinations.length > 4}
					<span
						class="flex size-6 items-center justify-center rounded-full border border-border bg-muted text-xs font-medium text-muted-foreground ring-2 ring-background"
					>
						+{accountDestinations.length - 4}
					</span>
				{/if}
			</span>
		</span>
	{/if}
{/snippet}

{#snippet postList(items: ActivityItem[], emptyTitle: string)}
	{#if items.length === 0}
		<EmptyState
			themeIconRole="file"
			title={searchTerm ? m.engagement_no_posts_found() : emptyTitle}
			actionLabel={searchTerm ? undefined : m.common_new_post()}
			onAction={searchTerm ? undefined : () => ui.startNewPost()}
			variant="muted"
		/>
	{:else if activeTab === 'drafts' && inventoryView === 'grid'}
		<PublicationDraftGallery
			publications={items.map((post) => post.publication)}
			{accounts}
			{selecting}
			bind:selectedIds
		/>
	{:else if items.length > 0}
		<div
			class={inventoryView === 'grid'
				? 'publication-masonry'
				: 'divide-y overflow-hidden rounded-xl border bg-card text-card-foreground'}
			use:publicationMasonry={inventoryView === 'grid'}
			data-testid={inventoryView === 'grid' ? 'publication-grid' : 'publication-list'}
		>
			{#each items as post (post.id)}
				{@const statusIconValue = statusIcon(post)}
				{@const accountDestinations = [
					...new Map(
						post.destinations.map((destination) => [destination.social_account_id, destination])
					).values()
				]}
				<ContextMenu.Root>
					<ContextMenu.Trigger disabled={inventoryView === 'grid'}>
						{#snippet child({ props })}
							<article
								{...props}
								class={[
									'group min-w-0 hover:bg-muted/30',
									inventoryView === 'grid'
										? 'overflow-hidden rounded-xl border bg-card p-3 text-card-foreground sm:p-4'
										: 'px-3 py-1.5 sm:px-4'
								]}
							>
								{#if inventoryView === 'grid'}
									{@const gridMedia = publicationPreviewMedia(post.publication)}
									<div class="flex min-h-8 items-center gap-2 text-xs">
										{#if activeTab === 'drafts' && selecting}
											<Label
												for={`post-select-${post.id}`}
												class="-ms-2 flex min-h-11 min-w-11 shrink-0 items-center justify-center"
												><Checkbox
													id={`post-select-${post.id}`}
													aria-label={m.batch_select_post()}
													checked={selectedIds.includes(post.id)}
													disabled={!selectedIds.includes(post.id) && selectedIds.length >= 20}
													onCheckedChange={(checked) => {
														selectedIds =
															checked === true
																? [...selectedIds, post.id]
																: selectedIds.filter((id) => id !== post.id);
													}}
												/></Label
											>
										{/if}
										{#if statusBadgeLabel(post)}
											<span
												class={[
													'inline-flex shrink-0 items-center gap-1 font-medium',
													publicationStatusTextClass(post.status)
												]}
											>
												{#if statusIconValue.kind === 'protected'}
													<ProtectedIcon icon={statusIconValue.role} class="size-3.5" />
												{:else}
													<ThemeIcon role={statusIconValue.role} class="size-3.5" />
												{/if}
												{statusBadgeLabel(post)}
											</span>
											<span aria-hidden="true" class="text-muted-foreground">·</span>
										{/if}
										<time
											datetime={publicationActivityOccurrence(post)}
											class="min-w-0 truncate text-muted-foreground"
										>
											{formatDateTime(publicationActivityOccurrence(post))}
										</time>
										{#if activeTab !== 'drafts'}
											<Button
												variant="ghost"
												size="icon-sm"
												class="ms-auto -me-1.5 shrink-0 text-muted-foreground hover:text-foreground"
												onclick={() => goto(resolveAppPath(post.href))}
												aria-label={post.status === 'published' || post.status === 'publishing'
													? m.activity_view_post({ title: truncate(postActionTitle(post), 40) })
													: m.activity_edit_post({ title: truncate(postActionTitle(post), 40) })}
											>
												<ThemeIcon
													role={post.status === 'published' || post.status === 'publishing'
														? 'eye'
														: 'edit'}
													class="size-4"
												/>
											</Button>
										{/if}
									</div>
									<a
										href={resolveAppPath(post.href)}
										dir="auto"
										class="mt-1.5 line-clamp-6 block rounded-sm text-sm leading-6 break-words whitespace-pre-line text-foreground focus-visible:outline-2 focus-visible:outline-ring"
									>
										{post.content}
									</a>
									{#if gridMedia && !missingRowMedia.has(gridMedia.id)}
										<span
											class="mt-3 block aspect-video overflow-hidden rounded-lg border bg-muted"
										>
											{#if gridMedia.poster_thumbnail_url}
												<img
													src={getAuthenticatedMediaURL(gridMedia.poster_thumbnail_url)}
													alt=""
													loading="lazy"
													class="size-full object-cover"
													onerror={() => missingRowMedia.add(gridMedia.id)}
												/>
											{:else}
												<MediaPreviewImage
													mediaId={gridMedia.id}
													alt=""
													class="size-full object-cover"
													onMissing={() => missingRowMedia.add(gridMedia.id)}
												/>
											{/if}
										</span>
									{/if}
									{#if post.isThread || post.publication.review_state || post.destinations?.length}
										<div
											class="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted-foreground"
										>
											{#if post.destinations?.length}
												<Tip label={accountDestinations.map(destinationName).join(', ')}>
													{#snippet trigger(tipProps)}
														<span
															{...tipProps}
															tabindex="-1"
															class="flex items-center -space-x-1.5"
														>
															<span class="sr-only"
																>{accountDestinations.map(destinationName).join(', ')}</span
															>
															{#each accountDestinations.slice(0, 5) as destination (destination.social_account_id)}
																{@const account = destinationAccount(destination)}
																<span class="rounded-full ring-2 ring-card" aria-hidden="true">
																	<SocialAccountAvatar
																		name={destinationName(destination)}
																		platform={destination.platform}
																		avatarUrl={account?.account_avatar_url}
																		size="sm"
																	/>
																</span>
															{/each}
															{#if accountDestinations.length > 5}
																<span
																	class="flex size-6 items-center justify-center rounded-full bg-muted text-xs font-medium ring-2 ring-card"
																	aria-hidden="true">+{accountDestinations.length - 5}</span
																>
															{/if}
														</span>
													{/snippet}
												</Tip>
											{/if}
											{#if post.isThread}<span>{postCountLabel(post.postCount)}</span>{/if}
											{#if post.publication.review_state === 'pending'}<span
													>{m.review_pending()}</span
												>
											{:else if post.publication.review_state === 'needs_review'}<span
													>{m.review_needs_review()}</span
												>
											{:else if post.publication.review_state === 'changes_requested'}<span
													class="text-destructive">{m.review_changes_requested()}</span
												>
											{:else if post.publication.review_state === 'approved'}<span
													>{m.review_approved()}</span
												>{/if}
										</div>
									{/if}
									{@render deliveryDetails(post, accountDestinations)}
								{:else}
									{@const rowMedia = publicationPreviewMedia(post.publication)}
									<div class="flex min-h-11 items-center gap-3">
										{#if activeTab === 'drafts' && selecting}
											<Label
												for={`post-select-${post.id}`}
												class="flex min-h-11 min-w-11 shrink-0 items-center justify-center"
												><Checkbox
													id={`post-select-${post.id}`}
													aria-label={m.batch_select_post()}
													checked={selectedIds.includes(post.id)}
													disabled={!selectedIds.includes(post.id) && selectedIds.length >= 20}
													onCheckedChange={(checked) => {
														selectedIds =
															checked === true
																? [...selectedIds, post.id]
																: selectedIds.filter((id) => id !== post.id);
													}}
												/></Label
											>
										{:else if rowMedia && !missingRowMedia.has(rowMedia.id)}
											<span
												class="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md border bg-muted"
											>
												{#if rowMedia.poster_thumbnail_url}
													<img
														src={getAuthenticatedMediaURL(rowMedia.poster_thumbnail_url)}
														alt=""
														loading="lazy"
														class="size-full object-cover"
														onerror={() => missingRowMedia.add(rowMedia.id)}
													/>
												{:else}
													<MediaPreviewImage
														mediaId={rowMedia.id}
														alt=""
														class="size-full object-cover"
														onMissing={() => missingRowMedia.add(rowMedia.id)}
													/>
												{/if}
											</span>
										{/if}
										<div class="min-w-0 flex-1">
											<a
												href={resolveAppPath(post.href)}
												dir="auto"
												class="block truncate rounded-sm text-sm font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring"
											>
												{truncate(post.content, 140)}
											</a>
											<!-- Phones have no room for the trailing columns, so time, thread size and accounts sit under the text. -->
											<div
												class="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground sm:hidden"
												data-testid="publication-row-meta"
											>
												<time
													datetime={publicationActivityOccurrence(post)}
													class="min-w-0 truncate"
												>
													{formatDateTime(publicationActivityOccurrence(post))}
												</time>
												{#if post.isThread}
													<span class="shrink-0">{postCountLabel(post.postCount)}</span>
												{/if}
												{@render destinationMarks(post, accountDestinations, 'meta')}
											</div>
										</div>
										{#if post.isThread}
											<span class="hidden shrink-0 text-xs text-muted-foreground sm:inline">
												{postCountLabel(post.postCount)}
											</span>
										{/if}
										{#if post.publication.review_state === 'pending'}
											<span class="hidden shrink-0 text-xs text-muted-foreground sm:inline"
												>{m.review_pending()}</span
											>
										{:else if post.publication.review_state === 'needs_review'}
											<span class="shrink-0 text-xs text-muted-foreground"
												>{m.review_needs_review()}</span
											>
										{:else if post.publication.review_state === 'changes_requested'}
											<span class="shrink-0 text-xs text-destructive"
												>{m.review_changes_requested()}</span
											>
										{:else if post.publication.review_state === 'approved'}
											<span class="hidden shrink-0 text-xs text-muted-foreground sm:inline"
												>{m.review_approved()}</span
											>
										{/if}
										{@render destinationMarks(post, accountDestinations)}
										{#if statusBadgeLabel(post)}
											<span
												class={`shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium ${publicationStatusTextClass(post.status)}`}
											>
												{statusBadgeLabel(post)}
											</span>
										{/if}
										<time
											datetime={publicationActivityOccurrence(post)}
											class="hidden shrink-0 text-end text-xs text-muted-foreground tabular-nums sm:inline-block sm:w-32"
										>
											{formatDateTime(publicationActivityOccurrence(post))}
										</time>
										{#if activeTab !== 'drafts'}
											<Button
												variant="ghost"
												size="icon-sm"
												class="shrink-0 [@media(pointer:coarse)]:size-11"
												onclick={() => goto(resolveAppPath(post.href))}
												aria-label={post.status === 'published' || post.status === 'publishing'
													? m.activity_view_post({ title: truncate(postActionTitle(post), 40) })
													: m.activity_edit_post({ title: truncate(postActionTitle(post), 40) })}
											>
												{#if post.status === 'published' || post.status === 'publishing'}
													<ThemeIcon role="eye" class="size-4" />
												{:else}
													<ThemeIcon role="edit" class="size-4" />
												{/if}
											</Button>
										{/if}
										<ObjectActionsMenu
											label={m.publication_menu_actions_for({
												title: truncate(postActionTitle(post), 40)
											})}
											entries={postMenuEntries(post)}
											class="shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(pointer:coarse)]:size-11 [@media(pointer:coarse)]:opacity-100"
										/>
									</div>
									{@render deliveryDetails(post, accountDestinations)}
								{/if}
							</article>
						{/snippet}
					</ContextMenu.Trigger>
					<ContextMenu.Content class="min-w-52">
						<ObjectMenuEntries kind="context" entries={postMenuEntries(post)} />
					</ContextMenu.Content>
				</ContextMenu.Root>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet listTab(value: ActivityTab, label: string)}
	{@const count = tabCounts[value]}
	<TabsTrigger {value} aria-label={label}>
		{label}
		{#if count && value !== 'published'}
			<span class="font-normal text-muted-foreground tabular-nums" aria-hidden="true">{count}</span>
		{/if}
	</TabsTrigger>
{/snippet}

<svelte:head>
	<title>{m.common_posts()} — {appBranding.profile.display_name}</title>
</svelte:head>

<Tabs value={activeTab} onValueChange={selectActivityTab} class="min-w-0 flex-1">
	<PageContainer
		title={m.common_posts()}
		headerActionLayout={selecting ? 'responsive' : 'inline'}
		themeIconRole="publications"
		loading={initialLoading}
		loadingLayout={inventoryView === 'grid' ? 'grid' : 'list'}
		loadingMessage={offlinePaused ? m.app_offline_title() : m.common_loading()}
	>
		{#snippet navigation()}
			<div class="flex flex-col gap-3">
				<div class="flex w-full flex-wrap items-center gap-2">
					<PublicationViewSwitch view={inventoryView} />
					<ListSearch
						bind:value={searchQuery}
						label={m.common_search_posts()}
						onclear={() => (searchQuery = '')}
						clearLabel={m.posts_clear_search()}
						class="min-w-0 flex-1 sm:w-56"
					/>
				</div>
				<TabsList class="no-scrollbar">
					{@render listTab('scheduled', m.activity_tab_scheduled())}
					{@render listTab('published', m.activity_tab_published())}
					{@render listTab('failed', m.activity_tab_failed())}
					{@render listTab('drafts', m.common_drafts())}
				</TabsList>
			</div>
		{/snippet}
		{#snippet actions()}
			{#if activeTab === 'scheduled' && workspaceCtx.currentWorkspace?.role === 'admin'}<Button
					variant="ghost"
					size="sm"
					class="gap-1.5"
					href={resolve('settings') + '?tab=schedule#posting-schedule'}
				>
					<ThemeIcon role="calendar" class="size-4" /><span class="max-sm:sr-only"
						>{m.settings_posting_schedule()}</span
					>
				</Button>
			{/if}
			{#if workspaceCtx.currentWorkspace?.can_edit}
				{#if activeTab === 'drafts'}
					<Button
						variant="ghost"
						size="sm"
						onclick={() => {
							selecting = !selecting;
							selectedIds = [];
						}}>{selecting ? m.common_cancel() : m.batch_select()}</Button
					>
					{#if selecting}<BatchScheduleDialog
							workspaceId={currentWorkspaceID}
							publicationIds={selectedIds}
						/>{#if workspaceCtx.currentWorkspace.client_reviews_enabled}<BatchReviewDialog
								workspaceId={currentWorkspaceID}
								posts={reviewPosts}
								skipped={reviewPosts.length < selectedDrafts.length}
								onRemove={(id) => (selectedIds = selectedIds.filter((selected) => selected !== id))}
								onSent={() => {
									selectedIds = [];
									selecting = false;
								}}
							/>{/if}{/if}
				{/if}
			{/if}
		{/snippet}

		{#if visibleError && currentViewLoaded}
			<AppToast
				message={visibleError}
				tone={error ? 'error' : 'warning'}
				onDismiss={() => {
					error = '';
					queryError = '';
				}}
				actionLabel={m.common_refresh()}
				onAction={() => void loadData()}
			/>
		{:else if visibleError}
			<InlineNotice tone="error" message={visibleError}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => loadData()}
						>{m.common_refresh()}</Button
					>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if successMessage}
			<AppToast message={successMessage} tone="success" onDismiss={() => (successMessage = '')} />
		{/if}
		{#if currentViewLoaded && activePosts.length > 0 && searchTerm}
			{@const count =
				activeTab === 'failed' || !publicationsInfinite.hasNextPage
					? activePosts.length
					: publicationPage.total}
			<p role="status" class="mb-3 text-xs text-muted-foreground">{postCountLabel(count)}</p>
		{/if}
		{#if currentViewLoaded}
			<TabsContent value="scheduled">
				{@render postList(scheduledPosts, m.activity_empty_scheduled_title())}
			</TabsContent>
			<TabsContent value="published">
				{@render postList(publishedPosts, m.activity_empty_published_title())}
			</TabsContent>
			<TabsContent value="failed">
				{#if failureGroups.length > 0}
					<div class="mb-6 space-y-3" role="group" aria-label={m.activity_recovery_queue()}>
						{#each failureGroups as group (group.key)}
							<div
								class="flex flex-col gap-3 rounded-xl border bg-muted/20 p-4 sm:flex-row sm:items-center"
							>
								<div class="min-w-0 flex-1">
									<p class="font-medium">{group.label}</p>
									<p class="mt-1 text-sm text-muted-foreground">
										{group.postIDs.size === 1
											? m.activity_recovery_affected_one()
											: m.activity_recovery_affected({ count: group.postIDs.size })}
										{#if group.sampleDestination.error_message}
											· {group.sampleDestination.error_message}
										{/if}
									</p>
								</div>
								<Button
									variant="outline"
									size="sm"
									onclick={() => runGroupAction(group)}
									disabled={retryingGroup === group.key}
								>
									{destinationActionLabel(group.sampleDestination)}
								</Button>
							</div>
						{/each}
					</div>
				{/if}
				{@render postList(failedPosts, m.activity_empty_failed_title())}
				{#if failedJobs.length > 0}
					<Disclosure
						summary={m.activity_technical_details({ count: failedJobsPage.total })}
						class="mt-6 border-t pt-4"
						summaryClass="text-xs font-normal text-muted-foreground hover:text-foreground"
					>
						<p class="mt-2 max-w-2xl text-xs leading-5 text-muted-foreground">
							{m.activity_technical_details_description()}
						</p>
						<div class="mt-3 divide-y rounded-md bg-muted/35 px-4">
							{#each failedJobs as job (job.id)}
								<div class="flex items-start justify-between gap-4 py-3 text-sm">
									<div>
										<p class="font-medium">{job.type.replaceAll('_', ' ')}</p>
										<p class="mt-1 text-xs text-destructive">
											{job.last_error || m.activity_delivery_failed()}
										</p>
									</div>
									{#if failedJobHref(job)}
										<Button
											variant="ghost"
											size="sm"
											onclick={() => goto(resolveAppPath(failedJobHref(job)))}
											>{m.common_open_post()}</Button
										>
									{/if}
								</div>
							{/each}
						</div>
						<div class="flex min-h-10 items-center justify-between gap-3 py-3">
							<span class="text-xs text-muted-foreground tabular-nums" aria-live="polite">
								{failedJobs.length} / {failedJobsPage.total}
							</span>
							{#if failedJobsInfinite.hasNextPage}
								<Button
									variant="outline"
									size="sm"
									disabled={loading || failedJobsInfinite.isFetchingNextPage}
									onclick={loadMoreFailedJobs}
								>
									{#if failedJobsInfinite.isFetchingNextPage}
										<ThemeIcon
											role="refresh"
											class="me-1.5 size-3.5 animate-spin motion-reduce:animate-none"
										/>
									{/if}
									{m.activity_load_more_jobs({
										count: Math.min(jobPageSize, failedJobsPage.total - failedJobs.length)
									})}
								</Button>
							{/if}
						</div>
					</Disclosure>
				{/if}
			</TabsContent>
			<TabsContent value="drafts">
				{@render postList(drafts, m.activity_empty_drafts_title())}
			</TabsContent>
			{#if publicationsInfinite.hasNextPage}
				<div class="mt-6 flex min-h-10 items-center justify-between gap-3 border-t pt-4">
					<span class="text-xs text-muted-foreground tabular-nums" aria-live="polite">
						{m.posts_results_count({ shown: posts.length, total: publicationPage.total })}
					</span>
					<Button
						variant="outline"
						size="sm"
						disabled={loading || publicationsInfinite.isFetchingNextPage}
						onclick={loadMorePublicationHistory}
					>
						{#if publicationsInfinite.isFetchingNextPage}
							<ThemeIcon
								role="refresh"
								class="me-1.5 size-3.5 animate-spin motion-reduce:animate-none"
							/>
						{/if}
						{m.common_load_more()}
					</Button>
				</div>
			{/if}
		{/if}
	</PageContainer>
</Tabs>

<PlanDraftDialog bind:open={planDialogOpen} draft={draftToPlan} timeZone={planTimeZone} />

<DestructiveConfirmDialog
	bind:open={deleteDialogOpen}
	title={deleteTargetKind === 'remove'
		? m.common_remove_from_openpost()
		: m.day_posts_delete_confirm()}
	description={deleteTargetKind === 'remove'
		? m.publication_remove_description()
		: m.day_posts_delete_body()}
	confirmLabel={deleteTargetKind === 'remove' ? m.common_remove_from_openpost() : undefined}
	onConfirm={deletePost}
/>

{#if repeatTarget && canEditPosts && repeatTarget.workspace_id === workspaceCtx.currentWorkspace?.id}
	<RepeatPostDialog
		post={repeatTarget}
		onclose={() => {
			repeatTarget = null;
		}}
	/>
{/if}
