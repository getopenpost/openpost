<script lang="ts">
	import { pop } from '@openpost/ui/motion';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { formatShortcut } from '#lib/shortcuts.ts';
	import { countPlatformText, countUTF8Bytes, PLATFORM_LIMITS } from '@openpost/platform-text';
	import { page } from '$app/state';
	import EngagementReview from '#lib/components/engagement-review.svelte';
	import EngagementAutomation, {
		canAutomateComment,
		commentAutomationLink
	} from '#lib/components/engagement-automation.svelte';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		engagementQueryOptions,
		inboxPublicationsQueryOptions,
		inboxQueryKeys,
		type CommentTriageFilter,
		type EngagementPage
	} from '@openpost/query-catalog';
	import { createInfiniteQuery } from '@tanstack/svelte-query';
	import { onDestroy, tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { auth } from '#lib/stores/auth.ts';
	import { inboxSendOperation } from '#lib/inbox-send-operation.ts';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { queryClient } from '#lib/query/client.ts';
	import { inboxQueryAPI } from '#lib/query/inbox.ts';
	import { settleQueryMutationSession } from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { notificationInbox } from '#lib/stores/notifications.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { formatActivityTime, formatFullTimestamp } from '#lib/relative-time.ts';
	import {
		isSubmitShortcut,
		groupTriageItems,
		replyCharacterLimit,
		triageCommand
	} from '#lib/inbox-triage.ts';
	import { formatSocialAccountName, getPlatformKey, getPlatformName } from '#lib/utils.ts';
	import CommentLabelFilter from './comment-label-filter.svelte';
	import CommentLabels from './comment-labels.svelte';
	import InboxToolbar from '../inbox-toolbar.svelte';
	import InboxUpdates from '#lib/components/inbox-updates.svelte';
	import InboxCollectionIssues, {
		type CollectionIssue
	} from '#lib/components/inbox-collection-issues.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import { showToast as notify } from '#lib/toast.ts';
	import { goto } from '$app/navigation';
	import { commentReference } from '#lib/scratchpad/save-reference.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { referenceSaver } from '#lib/scratchpad/client.ts';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Textarea } from '@openpost/ui/components/textarea';
	import DestinationOptionCombobox from '#lib/components/destination-option-combobox.svelte';
	import { allFeatureEffectiveDisabled, collectiveDisabledReason } from '#lib/feature-disabled.ts';
	import {
		fetchKeepingScroll,
		inboxAccounts,
		accountName,
		inboxRefresh,
		initialInboxFilters,
		type InboxFilters,
		inboxViewGuard,
		knownPlatforms,
		relativeClock,
		updateInfinitePages,
		type InboxView
	} from '../inbox-shared.svelte.ts';
	import InboxFeatureDisabled from '../inbox-feature-disabled.svelte';
	import InboxRetryNotice from '../inbox-retry-notice.svelte';

	type EngagementItem = components['schemas']['EngagementItem'];
	const FOLLOW_UP_VIEW = 'follow-up';
	type EngagementSyncState = components['schemas']['EngagementSyncState'];
	type Publication = components['schemas']['PublicationResponse'];
	type SocialAccount = components['schemas']['AccountResponse'];
	type EngagementQueryKey = ReturnType<typeof inboxQueryKeys.engagement>;
	type ProviderAction = 'reply' | 'delete_reply' | 'hide' | 'delete' | 'like' | 'unlike';
	type EngagementMutationScope = InboxView & {
		itemID: string;
		queryKey: EngagementQueryKey;
		unreadOnly: boolean;
		followUpOnly: boolean;
	};

	/** The Workspace this instance belongs to; the page remounts it on a switch. */
	let { workspaceId }: { workspaceId: string } = $props();

	// The follow-up view lives in the URL so it survives a reload. It shows read items too,
	// since people usually flag a question while reading it.
	const followUpOnly = $derived(page.url.searchParams.get('view') === FOLLOW_UP_VIEW);
	let mainFilters = $state.raw(initialInboxFilters);
	const filters = $derived(followUpOnly ? { ...mainFilters, unreadOnly: false } : mainFilters);
	const {
		platform: platformFilter,
		accountId: accountFilter,
		archived,
		unreadOnly
	} = $derived(filters);
	const feeds = [
		{ kind: 'comment', id: 'comments', emptyTitle: m.engagement_comments_empty_title },
		{ kind: 'mention', id: 'mentions', emptyTitle: m.inbox_mentions_empty_title },
		{ kind: 'review', id: 'reviews', emptyTitle: m.engagement_reviews_empty_title }
	] as const;
	const feed = $derived(feeds.find(({ kind }) => kind === page.url.searchParams.get('kind')));
	const kindFilter = $derived(feed?.kind);
	const includesComments = $derived(!kindFilter || kindFilter === 'comment');
	let searchQuery = $state('');
	let selectedPublication = $state.raw<Publication | null>(null);
	let publicationQuerySearch = $state('');
	let publicationFilter = $state('');
	let replyItemId = $state('');
	let replyBody = $state('');
	let activeItemId = $state('');
	let actionInFlight = $state('');
	let actionRequestSequence = 0;
	let appliedActionViewKey = '';
	let confirmItem = $state.raw<EngagementItem | null>(null);
	let confirmScope = $state.raw<EngagementMutationScope | null>(null);
	let confirmAction = $state<'hide' | 'delete' | 'delete_reply'>('delete');
	let confirmDialogOpen = $state(false);
	const clock = relativeClock();
	/** Replies sent from this view, shown under their comment until the provider confirms them. */
	const sentReplies = new SvelteMap<string, string>();

	let selectedLabel = $state<CommentTriageFilter>();
	const triageFilter = $derived(includesComments ? selectedLabel : undefined);
	const engagementFilters = $derived({
		triageFilter,
		...filters,
		kind: kindFilter,
		followUpOnly,
		publicationId: publicationFilter,
		search: searchQuery,
		limit: 100
	});
	const engagementQuery = createInfiniteQuery(() =>
		engagementQueryOptions(inboxQueryAPI, workspaceId, engagementFilters)
	);
	const inboxAccountState = inboxAccounts(() => workspaceId);
	const { accountsQuery, featuresQuery } = inboxAccountState;
	const accounts = $derived(inboxAccountState.accounts);
	const engagementFeatures = $derived(inboxAccountState.features);
	const viewGuard = inboxViewGuard(() => workspaceId, engagementViewKey);
	const refreshState = inboxRefresh('engagement', viewGuard, showToast);
	const publicationQuery = createInfiniteQuery(() =>
		inboxPublicationsQueryOptions(inboxQueryAPI, workspaceId, {
			search: publicationQuerySearch,
			limit: 50
		})
	);
	const items = $derived(
		uniqueByID((engagementQuery.data?.pages ?? []).flatMap((page) => page.items ?? []))
	);
	const triageEnabled = $derived(engagementQuery.data?.pages[0]?.triage_enabled);
	$effect(() => {
		if (engagementQuery.data && !triageEnabled) selectedLabel = undefined;
	});
	const syncStates = $derived(engagementQuery.data?.pages[0]?.sync_states ?? []);
	const nextCursor = $derived(engagementQuery.data?.pages.at(-1)?.next_cursor ?? '');
	const loadingMore = $derived(engagementQuery.isFetchingNextPage);
	const loading = $derived(
		(engagementQuery.isFetching && !engagementQuery.isFetchingNextPage) || accountsQuery.isFetching
	);
	const error = $derived(
		engagementQuery.isError && !engagementQuery.data
			? toUserMessage(engagementQuery.error, m.engagement_load_failed())
			: ''
	);
	const backgroundError = $derived.by(() => {
		if (engagementQuery.isError && engagementQuery.data && !engagementQuery.isFetchNextPageError) {
			return toUserMessage(engagementQuery.error, m.engagement_load_failed());
		}
		if (accountsQuery.isError)
			return toUserMessage(accountsQuery.error, m.engagement_load_failed());
		if (featuresQuery.isError)
			return toUserMessage(featuresQuery.error, m.engagement_load_failed());
		return '';
	});
	const pageError = $derived(
		engagementQuery.isFetchNextPageError
			? toUserMessage(engagementQuery.error, m.engagement_page_failed())
			: ''
	);
	const publications = $derived(
		uniqueByID((publicationQuery.data?.pages ?? []).flatMap((page) => page.items))
	);
	const publicationCursor = $derived(publicationQuery.data?.pages.at(-1)?.nextCursor ?? '');
	const publicationLoading = $derived(
		publicationQuery.isPending || publicationQuery.isFetchingNextPage
	);
	const publicationError = $derived(
		publicationQuery.isError
			? toUserMessage(publicationQuery.error, m.engagement_publications_failed())
			: ''
	);
	const initialLoading = $derived(
		Boolean(workspaceId) &&
			((engagementQuery.isPending && !engagementQuery.data) ||
				(accountsQuery.isPending && !accountsQuery.data) ||
				(accounts.length > 0 && featuresQuery.isPending && !featuresQuery.data)) &&
			!error
	);
	const engagementAllDisabled = $derived(
		accounts.length > 0 && allFeatureEffectiveDisabled(engagementFeatures, 'engagement')
	);
	const engagementReason = $derived(
		collectiveDisabledReason(engagementFeatures, 'engagement', {
			includeGeneric: false
		})
	);
	const engagementEmptyIsFeatureDisabled = $derived(
		engagementAllDisabled && items.length === 0 && !initialLoading && !error
	);
	const showEngagementDisabledNotice = $derived(engagementAllDisabled && items.length > 0);
	const platformOptions = $derived(knownPlatforms(items, accounts));
	const confirmPlatformName = $derived(
		confirmItem ? getPlatformName(confirmItem.platform) : m.engagement_heading()
	);
	const filteredSyncStates = $derived(
		syncStates.filter(
			(state) =>
				!['ok', 'pending', 'unsupported'].includes(state.status) &&
				(!feed || (state.feed || 'comments') === feed.id) &&
				(!platformFilter || state.platform === platformFilter) &&
				(!accountFilter || state.social_account_id === accountFilter)
		)
	);
	const recoveryGroups = $derived.by(() => {
		const groups = new SvelteMap<
			string,
			{
				key: string;
				kind: 'disabled' | 'reconnect' | 'retry' | 'unavailable' | 'investigate';
				account?: SocialAccount;
				platform: string;
				states: EngagementSyncState[];
			}
		>();
		for (const state of filteredSyncStates) {
			const kind = recoveryKind(state);
			const key = `${state.social_account_id}:${state.feed ?? 'comments'}:${kind}:${state.error_code || state.status}`;
			const group = groups.get(key) ?? {
				key,
				kind,
				account: inboxAccountState.find(state.social_account_id),
				platform: state.platform,
				states: []
			};
			group.states.push(state);
			groups.set(key, group);
		}
		const priority = {
			disabled: 0,
			reconnect: 1,
			investigate: 2,
			retry: 3,
			unavailable: 4
		} as const;
		return [...groups.values()].toSorted(
			(left, right) => priority[left.kind] - priority[right.kind]
		);
	});
	const matchingTotal = $derived(engagementQuery.data?.pages[0]?.total ?? 0);
	const emptyTitle = $derived(feed?.emptyTitle() ?? m.engagement_empty_title());
	// A feature the owner turned off is a choice, not a collection problem; the
	// empty state already explains how to turn it on.
	const collectionIssues = $derived<CollectionIssue[]>(
		recoveryGroups
			.filter((group) => group.kind !== 'disabled')
			.map((group) => {
				const state = group.states[0];
				return {
					key: group.key,
					name: group.account ? accountName(group.account) : getPlatformName(group.platform),
					platform: group.platform,
					avatarUrl: group.account?.account_avatar_url,
					title: recoveryRecommendation(group.kind, group.states.length),
					// Reconnecting is the whole message; the provider's wording would repeat it.
					detail: group.kind === 'reconnect' ? undefined : syncStateMessage(state),
					action:
						group.kind === 'reconnect'
							? { label: m.common_manage_accounts(), href: '/settings?tab=accounts' }
							: group.kind === 'retry' || group.kind === 'investigate'
								? { label: m.engagement_refresh(), onclick: refresh, disabled: refreshState.busy }
								: undefined
				};
			})
	);
	// Group only known OpenPost publications. Keep remote IDs and reply trees
	// local to a single destination, even when two networks reuse an ID.
	const groupedItems = $derived(groupTriageItems(items));
	const triageOrder = $derived(
		groupedItems.flatMap((group) => group.threads.flatMap((thread) => thread.items))
	);
	const publicationOptions = $derived.by(() => {
		const options = publications.map((publication) => ({
			value: publication.id,
			label: publicationLabel(publication)
		}));
		if (
			selectedPublication &&
			!options.some((option) => option.value === selectedPublication?.id)
		) {
			options.unshift({
				value: selectedPublication.id,
				label: publicationLabel(selectedPublication)
			});
		}
		return [{ value: '', label: m.common_all_posts() }, ...options];
	});

	$effect(() => {
		const nextViewKey = engagementViewKey();
		if (nextViewKey === appliedActionViewKey) return;
		appliedActionViewKey = nextViewKey;
		actionRequestSequence += 1;
		actionInFlight = '';
	});

	function delayedSearch(apply: (query: string) => void) {
		let timer: ReturnType<typeof setTimeout>;
		onDestroy(() => clearTimeout(timer));
		return (query: string) => {
			clearTimeout(timer);
			if (!query) apply('');
			else timer = setTimeout(() => apply(query), 250);
		};
	}
	const searchPublications = delayedSearch((query) => (publicationQuerySearch = query));
	const searchInbox = delayedSearch((query) => (searchQuery = query));

	function changeFilters(next: InboxFilters) {
		if (next.search !== filters.search) searchInbox(next.search.trim());
		mainFilters = followUpOnly ? { ...next, unreadOnly: mainFilters.unreadOnly } : next;
	}

	function selectView(view: 'unread' | 'all' | 'follow-up') {
		if (view !== 'follow-up') mainFilters = { ...mainFilters, unreadOnly: view === 'unread' };
		if (followUpOnly === (view === 'follow-up')) return;
		const url = new URL(page.url.href);
		if (view === 'follow-up') url.searchParams.set('view', FOLLOW_UP_VIEW);
		else url.searchParams.delete('view');
		void goto(url, { replace: true, reset: false });
	}

	function selectPublication(value: string) {
		publicationFilter = value;
		selectedPublication = publications.find((publication) => publication.id === value) ?? null;
	}

	function uniqueByID<T extends { id: string }>(items: T[]): T[] {
		return [...new Map(items.map((item) => [item.id, item])).values()];
	}

	function rowElement(id: string) {
		return document.querySelector<HTMLElement>(`[data-engagement-id="${CSS.escape(id)}"]`);
	}

	function loadMoreEngagement() {
		return fetchKeepingScroll(
			() => window,
			'data-engagement-id',
			() => engagementQuery.fetchNextPage()
		);
	}

	function refresh() {
		if (!engagementAllDisabled) return refreshState.run();
	}

	async function dismissLabel(item: EngagementItem, field: 'spam' | 'labels', dismissed = true) {
		if (!workspaceCtx.currentWorkspace?.can_edit || actionInFlight) return;
		const view = viewGuard.capture();
		const sequence = ++actionRequestSequence;
		actionInFlight = item.id;
		try {
			const { error, response } = await client.PUT('/engagement/{item_id}/triage', {
				params: { path: { item_id: item.id } },
				body: { workspace_id: view.workspaceID, field, dismissed }
			});
			if (!settleQueryMutationSession(view.session, response)) return;
			if (error) throw error;
			const affected = [{ queryKey: inboxQueryKeys.engagementRoot(view.workspaceID) }];
			await reconcileQueryMutation(queryClient, view.session, {
				cancel: affected,
				invalidate: affected
			});
			if (dismissed && viewGuard.isCurrent(view))
				showToast(
					field === 'spam' ? m.engagement_triage_cleared() : m.engagement_triage_dismissed(),
					'success',
					() => {
						if (viewGuard.isCurrent(view)) void dismissLabel(item, field, false);
					}
				);
		} catch (cause) {
			if (viewGuard.isCurrent(view))
				showToast(toUserMessage(cause, m.engagement_action_failed()), 'error');
		} finally {
			if (sequence === actionRequestSequence) actionInFlight = '';
		}
	}

	async function markAllMatchingRead() {
		if (!workspaceId || !workspaceCtx.currentWorkspace?.can_edit || actionInFlight) return;
		const view = captureEngagementMutationView('', unreadOnly);
		const filters = {
			workspace_id: view.workspaceID,
			platform: platformFilter,
			account_id: accountFilter,
			publication_id: publicationFilter,
			kind: kindFilter,
			search: searchQuery || undefined,
			follow_up_only: followUpOnly || undefined,
			triage_filter: triageFilter,
			archived
		};
		const sequence = ++actionRequestSequence;
		actionInFlight = 'bulk-read';
		try {
			const {
				data,
				error: apiError,
				response
			} = await client.POST('/engagement/read', { body: filters });
			if (!settleQueryMutationSession(view.session, response)) return;
			if (apiError || !data) throw new Error('bulk read failed');
			void notificationInbox.reconcileInboxRead(view);
			await reconcileQueryMutation(queryClient, view.session, {
				cancel: [{ queryKey: inboxQueryKeys.engagementRoot(view.workspaceID) }],
				invalidate: [{ queryKey: inboxQueryKeys.engagementRoot(view.workspaceID) }]
			});
			if (viewGuard.isCurrent(view))
				showToast(
					data.updated_count === 1
						? m.engagement_mark_all_read_success_one()
						: m.engagement_mark_all_read_success({ count: data.updated_count }),
					'success'
				);
		} catch {
			if (viewGuard.isCurrent(view)) showToast(m.engagement_action_failed(), 'error');
		} finally {
			if (sequence === actionRequestSequence) actionInFlight = '';
		}
	}

	async function setState(
		item: EngagementItem,
		state: { read?: boolean; archived?: boolean; follow_up?: boolean },
		announce = true,
		scope?: EngagementMutationScope & { action: ProviderAction }
	) {
		const view = scope ?? captureEngagementMutationView(item.id, unreadOnly);
		if (!view.workspaceID || (!scope && engagementAllDisabled)) return false;
		const trigger = document.activeElement;
		const restoreFocus =
			announce && !scope && state.archived === undefined && rowElement(item.id)?.contains(trigger);
		const index = triageOrder.findIndex((entry) => entry.id === item.id);
		const focusTarget = restoreFocus ? trigger : null;
		// Undo runs from a toast that disappears on click; bring the keyboard back to the item.
		const undo = (next: typeof state) => () =>
			void setState(item, next, false).then(async (done) => {
				if (!done) return;
				await engagementQuery.refetch();
				await restoreFocusNear(view, item.id, focusTarget, index);
			});
		const managesBusyState = scope === undefined;
		const requestSequence = managesBusyState ? ++actionRequestSequence : 0;
		if (managesBusyState && viewGuard.isCurrent(view)) actionInFlight = item.id;
		if (state.archived !== undefined && announce) moveActiveAwayFrom(item.id);
		try {
			const { error: apiError, response } = await client.POST('/engagement/state', {
				body: { workspace_id: view.workspaceID, ids: [item.id], ...state }
			});
			if (!settleQueryMutationSession(view.session, response)) return false;
			const scopeIsCurrent = viewGuard.isCurrent(view);
			if (apiError) {
				if (announce && scopeIsCurrent) showToast(m.engagement_action_failed(), 'error');
				return false;
			}
			if (state.read && scope?.action !== 'reply') void notificationInbox.reconcileInboxRead(view);
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				cancel: [{ queryKey: inboxQueryKeys.engagementRoot(view.workspaceID) }],
				reconcile: () => {
					// Replying or liking marks an item read without pulling it out from under the person.
					if (
						state.archived !== undefined ||
						(state.read && view.unreadOnly && announce) ||
						(state.follow_up === false && view.followUpOnly)
					) {
						updateInfinitePages<EngagementPage>(view.queryKey, (page) => ({
							...page,
							items: (page.items ?? []).filter((candidate) => candidate.id !== item.id),
							total: Math.max(0, page.total - 1)
						}));
					} else if (state.read !== undefined || state.follow_up !== undefined) {
						const now = new Date().toISOString();
						updateInfinitePages<EngagementPage>(view.queryKey, (page) => ({
							...page,
							items: (page.items ?? []).map((candidate) =>
								candidate.id === item.id
									? {
											...candidate,
											...(state.read !== undefined && {
												read_at: state.read ? now : undefined
											}),
											...(state.follow_up !== undefined && {
												follow_up_at: state.follow_up ? candidate.follow_up_at || now : undefined
											})
										}
									: candidate
							)
						}));
					}
				},
				invalidate: [
					{
						queryKey: inboxQueryKeys.engagementRoot(view.workspaceID),
						refetchType: 'none'
					}
				]
			});
			if (!reconciled) return false;
			if (announce && viewGuard.isCurrent(view)) {
				const archivedState = state.archived;
				const followUpState = state.follow_up;
				showToast(
					archivedState === true
						? m.engagement_archived_success()
						: archivedState === false
							? m.engagement_restored_success()
							: followUpState === true
								? m.engagement_follow_up_flagged()
								: followUpState === false
									? m.engagement_follow_up_cleared()
									: state.read === false
										? m.engagement_unread_success()
										: m.engagement_read_success(),
					'success',
					archivedState !== undefined
						? undo({ archived: !archivedState })
						: followUpState !== undefined
							? undo({ follow_up: !followUpState })
							: state.read !== undefined
								? undo({ read: !state.read })
								: undefined
				);
			}
			return true;
		} finally {
			if (managesBusyState && requestSequence === actionRequestSequence) actionInFlight = '';
			if (restoreFocus) await restoreFocusNear(view, item.id, trigger, index);
		}
	}

	/**
	 * Returns focus to the item, or where it used to be, once an action removed what held it.
	 * Leaves focus alone when the person moved it or switched filters or Workspaces meanwhile.
	 */
	async function restoreFocusNear(
		view: EngagementMutationScope,
		itemId: string,
		trigger: Element | null,
		index: number
	) {
		await tick();
		const active = document.activeElement;
		const focusLost =
			!active || active === document.body || Boolean(active.closest('[data-removed="true"]'));
		if (!focusLost || !viewGuard.isCurrent(view)) return;
		if (trigger instanceof HTMLElement && trigger.isConnected) {
			trigger.focus({ preventScroll: true });
			return;
		}
		const next = triageOrder.some((entry) => entry.id === itemId)
			? itemId
			: (triageOrder[index] ?? triageOrder[index - 1])?.id;
		if (next) focusRow(next);
		else
			document
				.querySelector<HTMLElement>('[data-testid="inbox-read-switch"] [aria-pressed="true"]')
				?.focus();
	}

	async function queueAction(item: EngagementItem, action: ProviderAction, announce = true) {
		if (!workspaceId || engagementAllDisabled || actionInFlight) return false;
		if (
			item.kind === 'review' &&
			(item.reply_operation_state === 'active' ||
				(action === 'reply' && countUTF8Bytes(replyBody.trim()) > 4096))
		)
			return false;
		const identity = auth.captureIdentity();
		if (!identity) return false;
		const scope = captureEngagementMutationView(item.id, unreadOnly);
		const requestSequence = ++actionRequestSequence;
		const submittedReply = action === 'reply' ? replyBody : '';
		actionInFlight = item.id;
		try {
			const operation = await inboxSendOperation(
				identity.userID,
				scope.workspaceID,
				`engagement:${item.id}:${action}`,
				submittedReply.trim()
			);
			if (!viewGuard.isCurrent(scope)) return false;
			const {
				data,
				error: apiError,
				response
			} = await client.POST('/engagement/{item_id}/actions', {
				params: { path: { item_id: item.id } },
				body: {
					workspace_id: scope.workspaceID,
					action,
					client_operation_id: operation.id,
					message: action === 'reply' ? submittedReply.trim() : undefined
				}
			});
			if (!settleQueryMutationSession(scope.session, response)) return false;
			if (apiError) {
				if (announce && viewGuard.isCurrent(scope)) {
					showToast(
						toUserMessage(
							{ ...apiError, status: response.status },
							m.engagement_action_failed_on({ platform: getPlatformName(item.platform) })
						),
						'error'
					);
				}
				return false;
			}
			operation.complete();
			// A queued reply acknowledges the notification even if the separate row update fails.
			if (action === 'reply') void notificationInbox.reconcileInboxRead(scope);
			if (item.kind === 'review' && data?.job_id) {
				updateInfinitePages<EngagementPage>(scope.queryKey, (page) => ({
					...page,
					items: (page.items ?? []).map((candidate) =>
						candidate.id === item.id
							? { ...candidate, reply_job_id: data.job_id, reply_operation_state: 'active' }
							: candidate
					)
				}));
			}
			if (action === 'reply' && item.kind !== 'review')
				sentReplies.set(item.id, submittedReply.trim());
			if (
				action === 'reply' &&
				viewGuard.isCurrent(scope) &&
				replyItemId === item.id &&
				replyBody === submittedReply
			) {
				replyItemId = '';
				replyBody = '';
				void tick().then(() => focusRow(item.id));
			}
			if (action === 'like' || action === 'unlike') {
				const liked = action === 'like';
				const reconciled = await reconcileQueryMutation(queryClient, scope.session, {
					cancel: [{ queryKey: inboxQueryKeys.engagementRoot(scope.workspaceID) }],
					reconcile: () =>
						updateInfinitePages<EngagementPage>(scope.queryKey, (page) => ({
							...page,
							items: (page.items ?? []).map((candidate) =>
								candidate.id === item.id
									? { ...candidate, liked, can_like: !liked, can_unlike: liked }
									: candidate
							)
						}))
				});
				if (!reconciled) return false;
			}
			const stateUpdated = await setState(item, { read: true }, false, { ...scope, action });
			if (!stateUpdated) return false;
			const message = actionQueuedMessage(action, item.platform);
			if (announce && message && viewGuard.isCurrent(scope)) {
				showToast(message, 'success');
			}
			return viewGuard.isCurrent(scope);
		} catch {
			if (announce && viewGuard.isCurrent(scope)) {
				showToast(m.engagement_action_failed(), 'error');
			}
			return false;
		} finally {
			if (requestSequence === actionRequestSequence) actionInFlight = '';
		}
	}

	/** A specific toast for actions whose result is not already visible on the row. */
	function actionQueuedMessage(action: ProviderAction, platformKey: string): string {
		const platform = getPlatformName(platformKey);
		switch (action) {
			case 'reply':
				return m.engagement_reply_queued({ platform });
			case 'hide':
				return m.engagement_hide_queued({ platform });
			case 'delete':
				return m.engagement_delete_queued({ platform });
			case 'delete_reply':
				return m.engagement_delete_reply_queued({ platform });
			default:
				return '';
		}
	}

	function engagementViewKey() {
		return JSON.stringify([workspaceId, engagementFilters]);
	}

	function captureEngagementMutationView(
		itemID: string,
		requestedUnreadOnly: boolean
	): EngagementMutationScope {
		return {
			...viewGuard.capture(),
			itemID,
			queryKey: inboxQueryKeys.engagement(workspaceId, engagementFilters),
			unreadOnly: requestedUnreadOnly,
			followUpOnly
		};
	}

	function retryReads() {
		if (engagementQuery.isError) void engagementQuery.refetch();
		if (accountsQuery.isError) void accountsQuery.refetch();
		if (featuresQuery.isError) void featuresQuery.refetch();
	}

	function showToast(message: string, tone: 'success' | 'error', undo?: () => void) {
		notify(message, tone, undo ? { actionLabel: m.common_undo(), onAction: undo } : undefined);
	}

	let savingReferenceID = $state('');

	/** Saves the public words of a comment, never its author, as a Scratchpad reference. */
	const saveReference = referenceSaver();
	async function saveCommentReference(item: EngagementItem) {
		const requestedWorkspaceID = workspaceId;
		const body = commentReference(requestedWorkspaceID, item);
		if (!body || !workspaceCtx.currentWorkspace?.can_edit) return;
		savingReferenceID = item.id;
		try {
			const note = await saveReference(`engagement:${item.id}`, body);
			if (workspaceId !== requestedWorkspaceID) return;
			notify(m.create_follow_saved(), 'success', {
				actionLabel: m.create_follow_view(),
				onAction: () => void goto(resolveAppPath(`/ideate#scratch-${note.id}`))
			});
		} catch (cause) {
			if (cause instanceof DOMException && cause.name === 'AbortError') return;
			if (workspaceId === requestedWorkspaceID)
				notify(toUserMessage(cause, m.create_follow_failed()), 'error');
		} finally {
			if (savingReferenceID === item.id) savingReferenceID = '';
		}
	}

	function requestProviderAction(item: EngagementItem, action: 'hide' | 'delete' | 'delete_reply') {
		confirmItem = item;
		confirmScope = captureEngagementMutationView(item.id, unreadOnly);
		confirmAction = action;
		confirmDialogOpen = true;
	}

	async function confirmProviderAction(): Promise<DestructiveActionOutcome> {
		const item = confirmItem;
		const scope = confirmScope;
		const action = confirmAction;
		if (!item || !scope || scope.itemID !== item.id || !viewGuard.isCurrent(scope)) {
			return { ok: false };
		}
		const completed = await queueAction(item, action, false);
		if (confirmItem?.id !== item.id || confirmScope !== scope || !viewGuard.isCurrent(scope)) {
			return { ok: false };
		}
		if (completed) {
			confirmItem = null;
			confirmScope = null;
		}
		return {
			ok: completed,
			message: completed ? undefined : m.engagement_action_failed(),
			successMessage: completed ? actionQueuedMessage(action, item.platform) : undefined
		};
	}

	function openReply(item: EngagementItem) {
		if (replyItemId === item.id) {
			replyItemId = '';
			return;
		}
		replyItemId = item.id;
		activeItemId = item.id;
		replyBody = item.subject?.review?.owner_reply?.text ?? '';
		void tick().then(() => {
			const textarea = rowElement(item.id)?.querySelector<HTMLTextAreaElement>('textarea');
			textarea?.focus({ preventScroll: true });
			textarea?.form?.scrollIntoView({ block: 'nearest' });
		});
	}

	/** Archiving removes a row; keep the keyboard on the next one. */
	function moveActiveAwayFrom(id: string) {
		if (activeItemId !== id) return;
		const index = triageOrder.findIndex((item) => item.id === id);
		activeItemId = (triageOrder[index + 1] ?? triageOrder[index - 1])?.id ?? '';
	}

	function focusRow(id: string) {
		activeItemId = id;
		const element = rowElement(id);
		element?.focus({ preventScroll: true });
		element?.scrollIntoView({ block: 'nearest' });
	}

	function handleTriageKey(event: KeyboardEvent) {
		const target = event.target;
		const command = triageCommand(
			event,
			(selector) => target instanceof Element && Boolean(target.closest(selector))
		);
		if (!command || triageOrder.length === 0 || confirmDialogOpen) return;
		const index = triageOrder.findIndex((item) => item.id === activeItemId);
		const active = index >= 0 ? triageOrder[index] : undefined;
		if (command === 'next' || command === 'previous') {
			event.preventDefault();
			const nextIndex =
				index < 0
					? 0
					: Math.min(triageOrder.length - 1, Math.max(0, index + (command === 'next' ? 1 : -1)));
			const next = triageOrder[nextIndex];
			if (next) focusRow(next.id);
			return;
		}
		if (!active) return;
		if (command === 'reply' && active.can_reply && !hasTimestamp(active.deleted_at)) {
			event.preventDefault();
			if (replyItemId !== active.id) openReply(active);
			return;
		}
		if (command === 'archive' && actionInFlight !== active.id) {
			event.preventDefault();
			void setState(active, { archived: !archived }).then((done) => {
				if (done && activeItemId) void tick().then(() => focusRow(activeItemId));
			});
		}
	}

	function handleReplyKeydown(event: KeyboardEvent, item: EngagementItem) {
		if (isSubmitShortcut(event)) {
			event.preventDefault();
			if (replyCanSend(item)) void queueAction(item, 'reply');
			return;
		}
		if (event.key === 'Escape') {
			event.preventDefault();
			replyItemId = '';
			focusRow(item.id);
		}
	}

	function replyLimit(item: EngagementItem) {
		if (item.kind === 'review') return undefined;
		const account = accountFor(item);
		return replyCharacterLimit(
			getPlatformKey(item.platform),
			account?.limit_profile,
			PLATFORM_LIMITS
		);
	}

	function replyLength(item: EngagementItem) {
		return countPlatformText(getPlatformKey(item.platform), replyBody.trim());
	}

	function replyCanSend(item: EngagementItem) {
		const limit = replyLimit(item);
		return (
			Boolean(replyBody.trim()) &&
			actionInFlight !== item.id &&
			(limit === undefined || replyLength(item) <= limit) &&
			!(
				item.kind === 'review' &&
				(item.reply_operation_state === 'active' || countUTF8Bytes(replyBody.trim()) > 4096)
			)
		);
	}

	function accountFor(item: EngagementItem) {
		return inboxAccountState.find(item.social_account_id);
	}

	function replyingAs(item: EngagementItem) {
		const account = accountFor(item);
		return account
			? accountName(account)
			: formatSocialAccountName(item.account_username || '', item.platform) ||
					getPlatformName(item.platform);
	}

	function authorLabel(item: EngagementItem) {
		return item.subject?.review?.anonymous
			? m.engagement_anonymous_review()
			: item.author_name || item.author_handle || m.common_untitled_user();
	}

	function hasTimestamp(value: string | undefined) {
		return Boolean(value && !value.startsWith('0001-01-01'));
	}

	function publicationLabel(publication: Publication) {
		return publication.title || publication.source_text?.slice(0, 80) || m.common_untitled_post();
	}

	function groupMeta(firstItem: EngagementItem, count: number) {
		const account = accountFor(firstItem);
		const name = account
			? accountName(account)
			: formatSocialAccountName(firstItem.account_username || '', firstItem.platform) ||
				getPlatformName(firstItem.platform);
		const activity =
			firstItem.kind === 'review'
				? m.engagement_activity_reviews()
				: firstItem.kind === 'mention'
					? m.common_mentions()
					: count > 1
						? m.engagement_comment_count({ count })
						: firstItem.kind === 'comment' && firstItem.publication_id
							? m.engagement_one_comment()
							: '';
		return [name, getPlatformName(firstItem.platform), activity].filter(Boolean).join(' · ');
	}

	function syncStateMessage(state: EngagementSyncState) {
		if (state.status === 'rate_limited') {
			return m.engagement_rate_limited({ date: formatFullTimestamp(state.next_sync_at) });
		}
		if (state.status === 'failed') return m.engagement_collection_failed();
		return state.error_message || m.engagement_sync_delayed();
	}

	function recoveryKind(state: EngagementSyncState) {
		const code = state.error_code.toLocaleLowerCase();
		if (state.status === 'disabled' || code === 'feature_disabled') return 'disabled' as const;
		if (
			state.status === 'permission_required' ||
			code.includes('permission') ||
			code.includes('auth')
		) {
			return 'reconnect' as const;
		}
		if (state.status === 'not_found') return 'unavailable' as const;
		if (
			state.status === 'rate_limited' ||
			state.status === 'temporarily_unavailable' ||
			Boolean(state.next_sync_at)
		) {
			return 'retry' as const;
		}
		return 'investigate' as const;
	}

	function recoveryRecommendation(
		kind: 'disabled' | 'reconnect' | 'retry' | 'unavailable' | 'investigate',
		count: number
	) {
		if (kind === 'disabled') return m.engagement_feature_disabled_title();
		if (kind === 'reconnect')
			return count === 1
				? m.engagement_recovery_reconnect_one({ count })
				: m.engagement_recovery_reconnect({ count });
		if (kind === 'retry')
			return count === 1
				? m.engagement_recovery_retry_one({ count })
				: m.engagement_recovery_retry({ count });
		if (kind === 'unavailable')
			return count === 1
				? m.engagement_recovery_unavailable_one({ count })
				: m.engagement_recovery_unavailable({ count });
		return count === 1
			? m.engagement_recovery_investigate_one({ count })
			: m.engagement_recovery_investigate({ count });
	}
</script>

<svelte:head>
	<title>{m.common_inbox()} · {appBranding.profile.display_name}</title>
</svelte:head>

<svelte:window onkeydown={handleTriageKey} />

<PageContainer
	title={m.common_inbox()}
	themeIconRole="communications"
	headerActionLayout="inline"
	loading={initialLoading}
	loadingLayout="list"
	loadingItems={6}
>
	{#snippet actions()}
		<div class="flex items-center gap-1 sm:gap-2">
			<InboxCollectionIssues
				issues={collectionIssues}
				description={m.engagement_collection_issues_description()}
			/>
			{#if matchingTotal > 0}
				<Button
					variant="ghost"
					size="sm"
					class="hidden sm:inline-flex"
					onclick={() => void markAllMatchingRead()}
					disabled={!workspaceId ||
						!workspaceCtx.currentWorkspace?.can_edit ||
						Boolean(actionInFlight)}
				>
					<ThemeIcon role="check" class="size-4" />
					{m.common_mark_all_read()}
				</Button>
			{/if}
			<Button
				variant="outline"
				size="icon-sm"
				class="hidden sm:inline-flex"
				aria-label={m.engagement_refresh()}
				onclick={refresh}
				disabled={refreshState.busy || !workspaceId || engagementAllDisabled}
				data-testid="engagement-refresh"
			>
				<ThemeIcon
					role="refresh"
					class={refreshState.busy ? 'size-4 animate-spin motion-reduce:animate-none' : 'size-4'}
				/>
			</Button>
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
				<DropdownMenu.Content align="end" class="w-60">
					{#if matchingTotal > 0}
						<DropdownMenu.Item
							class="min-h-11"
							disabled={!workspaceCtx.currentWorkspace?.can_edit || Boolean(actionInFlight)}
							onSelect={() => void markAllMatchingRead()}
						>
							<ThemeIcon role="check" class="size-4" />{m.common_mark_all_read()}
						</DropdownMenu.Item>
					{/if}
					<DropdownMenu.Item
						class="min-h-11"
						disabled={refreshState.busy || engagementAllDisabled}
						onSelect={() => void refresh()}
					>
						<ThemeIcon role="refresh" class="size-4" />{m.engagement_refresh()}
					</DropdownMenu.Item>
					<DropdownMenu.Item class="min-h-11">
						{#snippet child({ props })}
							<a {...props} href="/grow">
								<ThemeIcon role="users" class="size-4" />{m.grow_find_people()}
							</a>
						{/snippet}
					</DropdownMenu.Item>
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		</div>
	{/snippet}

	{#snippet navigation()}
		<InboxToolbar
			{accounts}
			{platformOptions}
			{filters}
			onchange={changeFilters}
			followUp={{ active: followUpOnly, onchange: selectView }}
			active={feed?.id ?? 'all'}
			postFiltered={Boolean(publicationFilter)}
			labelFiltered={Boolean(triageFilter)}
		>
			<div class="grid gap-1.5">
				<label for="engagement-publication-filter" class="text-xs font-medium text-muted-foreground"
					>{m.common_post()}</label
				>
				<DestinationOptionCombobox
					id="engagement-publication-filter"
					value={publicationFilter}
					label={m.common_all_posts()}
					placeholder={m.common_all_posts()}
					searchPlaceholder={m.common_search_posts()}
					emptyLabel={m.engagement_no_posts_found()}
					loadingLabel={m.common_loading()}
					options={publicationOptions}
					loading={publicationLoading}
					hasMore={Boolean(publicationCursor)}
					loadMoreLabel={m.engagement_load_older_posts()}
					error={publicationError}
					retryLabel={m.common_retry()}
					class="h-11 w-full text-sm sm:h-9"
					onValueChange={selectPublication}
					onSearch={searchPublications}
					onLoadMore={() => void publicationQuery.fetchNextPage()}
					onRetry={() => void publicationQuery.refetch()}
				/>
			</div>
			{#if includesComments && (triageEnabled || triageFilter)}
				<CommentLabelFilter value={triageFilter} onchange={(filter) => (selectedLabel = filter)} />
			{/if}
		</InboxToolbar>
	{/snippet}

	<div class="space-y-4">
		<InboxUpdates {workspaceId} view="comments" viewKey={engagementViewKey()} />
		{#if backgroundError}
			<InboxRetryNotice message={backgroundError} onretry={retryReads} />
		{/if}

		{#if showEngagementDisabledNotice}
			<InboxFeatureDisabled
				testId="engagement"
				reason={engagementReason}
				notice={m.engagement_feature_disabled_notice()}
			/>
		{/if}
		{#if error && !engagementAllDisabled}
			<InboxRetryNotice message={error} onretry={() => void engagementQuery.refetch()} />
		{:else if engagementEmptyIsFeatureDisabled}
			<InboxFeatureDisabled
				testId="engagement"
				reason={engagementReason}
				empty={{ title: m.engagement_feature_disabled_title(), iconRole: 'communications' }}
			/>
		{:else if engagementQuery.data && items.length === 0 && !error}
			{#if accounts.length === 0}
				<EmptyState
					themeIconRole="communications"
					title={m.engagement_empty_title()}
					actionLabel={m.common_connect_an_account()}
					actionHref="/settings?tab=accounts"
					variant="muted"
				/>
			{:else if searchQuery}
				<EmptyState
					themeIconRole="communications"
					title={m.engagement_search_empty_title({ query: searchQuery })}
					actionLabel={m.posts_clear_search()}
					onAction={() => changeFilters({ ...filters, search: '' })}
					variant="muted"
				/>
			{:else if triageFilter}
				<EmptyState
					themeIconRole="tag"
					title={m.engagement_triage_empty()}
					actionLabel={m.engagement_triage_clear()}
					onAction={() => (selectedLabel = undefined)}
					variant="muted"
				/>
			{:else if followUpOnly}
				<EmptyState
					themeIconRole="time"
					title={m.engagement_follow_up_empty_title()}
					description={m.engagement_follow_up_empty_description()}
					actionLabel={m.engagement_follow_up_show_all()}
					onAction={() => selectView('all')}
					variant="muted"
				/>
			{:else if unreadOnly}
				<EmptyState
					themeIconRole="communications"
					title={m.common_you_re_all_caught_up()}
					actionLabel={m.engagement_empty_show_all()}
					onAction={() => changeFilters({ ...filters, unreadOnly: false })}
					variant="muted"
				/>
			{:else}
				<EmptyState themeIconRole="communications" title={emptyTitle} variant="muted" />
			{/if}
		{:else if items.length > 0}
			<div class="space-y-3" aria-busy={loading || loadingMore}>
				{#each groupedItems as group (group.key)}
					{@const main = group.threads[0].items[0]}
					{@const title =
						main.publication_title ||
						main.publication_excerpt ||
						(main.kind === 'review'
							? m.engagement_review_context()
							: main.kind === 'mention'
								? m.engagement_mention_context()
								: m.common_untitled_post())}
					{@const multiple = group.threads.length > 1}
					<section class="divide-y overflow-hidden rounded-lg border bg-card" aria-label={title}>
						{#if multiple}
							<h2 class="px-3 py-3 text-sm font-semibold break-words sm:px-4">
								<bdi>{title}</bdi>
							</h2>
						{/if}
						{#each group.threads as thread (thread.key)}
							{@const firstItem = thread.items[0]}
							{@const groupAccount = accountFor(firstItem)}
							<div>
								<header class="flex items-center gap-3 border-b px-3 py-2 sm:px-4">
									<SocialAccountAvatar
										name={groupAccount
											? accountName(groupAccount)
											: getPlatformName(firstItem.platform)}
										platform={firstItem.platform}
										avatarUrl={groupAccount?.account_avatar_url}
										size="sm"
										class="shrink-0"
									/>
									<div class="min-w-0 flex-1">
										{#if !multiple}
											<h2 class="truncate text-sm font-semibold"><bdi>{title}</bdi></h2>
										{/if}
										<p
											class={multiple
												? 'text-sm font-medium text-balance break-words'
												: 'text-xs break-words text-muted-foreground'}
										>
											<bdi>{groupMeta(firstItem, thread.items.length)}</bdi>
										</p>
									</div>
									{#if firstItem.provider_post_url}
										<Button
											href={firstItem.provider_post_url}
											target="_blank"
											rel="noreferrer"
											variant="ghost"
											size="icon-sm"
											aria-label={m.engagement_open_provider({
												platform: getPlatformName(firstItem.platform)
											})}
										>
											<ThemeIcon role="external-link" class="size-4" />
										</Button>
									{/if}
								</header>
								<div class="divide-y">
									{#each thread.items as item (item.id)}
										{@render engagementRow(item, thread.items)}
									{/each}
								</div>
							</div>
						{/each}
					</section>
				{/each}
			</div>
			{#if pageError}
				<InboxRetryNotice message={pageError} onretry={() => void loadMoreEngagement()} />
			{:else if nextCursor}
				<div class="flex justify-center pt-2">
					<Button
						variant="outline"
						disabled={loadingMore}
						onclick={() => void loadMoreEngagement()}
					>
						{loadingMore ? m.common_loading() : m.engagement_load_older()}
					</Button>
				</div>
			{/if}
		{/if}
	</div>
</PageContainer>

{#snippet engagementRow(item: EngagementItem, siblings: EngagementItem[])}
	{@const isRead = hasTimestamp(item.read_at)}
	{@const readAction = isRead ? m.engagement_mark_unread() : m.notifications_mark_read()}
	{@const isDeleted = hasTimestamp(item.deleted_at)}
	{@const isActive = activeItemId === item.id}
	{@const isChild = siblings.some((candidate) => candidate.remote_id === item.parent_remote_id)}
	{@const attachments = item.attachments ?? []}
	{@const sentReply = sentReplies.get(item.id)}
	{@const replied = hasTimestamp(item.replied_at)}
	{@const followUp = hasTimestamp(item.follow_up_at)}
	{@const time = item.remote_created_at || item.created_at}
	{@const limit = replyItemId === item.id ? replyLimit(item) : undefined}
	<article
		data-engagement-id={item.id}
		data-unread={!isRead}
		data-active={isActive}
		tabindex="-1"
		aria-label={`${authorLabel(item)}${isRead ? '' : `, ${m.notifications_status_unread()}`}`}
		class={[
			'group relative flex min-w-0 gap-3 px-3 py-2.5 transition-colors outline-none sm:px-4',
			'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
			isActive ? 'bg-muted/50' : 'hover:bg-muted/30',
			isChild && 'ms-5 border-s sm:ms-10'
		]}
		onfocusin={() => (activeItemId = item.id)}
	>
		<div class="relative mt-0.5 shrink-0">
			<div
				class="flex size-8 items-center justify-center overflow-hidden rounded-full bg-muted text-xs font-semibold"
				aria-hidden="true"
			>
				{#if item.author_avatar_url}
					<img src={item.author_avatar_url} alt="" class="size-full object-cover" loading="lazy" />
				{:else}
					{authorLabel(item).slice(0, 1).toUpperCase()}
				{/if}
			</div>
			{#if !isRead}
				<span
					class="absolute -start-0.5 -top-0.5 size-2.5 rounded-full border-2 border-card bg-primary"
					aria-hidden="true"
				></span>
			{/if}
		</div>
		<div class="min-w-0 flex-1">
			<div class="grid min-w-0 grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-x-2">
				<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:min-h-8 sm:flex-nowrap">
					<h3
						class={[
							'min-w-0 truncate text-sm max-sm:flex-auto',
							isRead ? 'font-medium' : 'font-semibold'
						]}
					>
						{authorLabel(item)}
					</h3>
					{#if item.author_handle && item.author_handle !== authorLabel(item)}
						<span class="hidden truncate text-xs text-muted-foreground sm:inline">
							{item.author_handle}
						</span>
					{/if}
					<Tip label={formatFullTimestamp(time)}>
						{#snippet trigger(tipProps)}
							<time
								{...tipProps}
								tabindex="-1"
								datetime={time}
								class="shrink-0 text-xs text-muted-foreground"
							>
								{formatActivityTime(time, clock.ms)}
							</time>
						{/snippet}
					</Tip>
					{#if hasTimestamp(item.edited_at) && !isDeleted}
						<span class="shrink-0 text-xs text-muted-foreground">{m.engagement_edited()}</span>
					{/if}
					{#if followUp}
						<span
							class="shrink-0 rounded-sm bg-primary/10 px-1.5 text-xs font-medium text-primary"
							data-testid="engagement-follow-up-badge">{m.engagement_follow_up_filter()}</span
						>
					{/if}
				</div>
				<!-- Row actions stay visible so touch and keyboard users never need hover to find them. -->
				<div
					class="flex flex-wrap items-center gap-0.5 max-sm:row-start-3 sm:col-start-2 sm:row-start-1 sm:flex-nowrap"
				>
					{#if item.can_reply && !isDeleted}
						<Button
							variant="ghost"
							size="sm"
							class="max-sm:min-w-11"
							aria-keyshortcuts="r"
							aria-label={m.engagement_reply()}
							aria-expanded={replyItemId === item.id}
							onclick={() => openReply(item)}
						>
							<ThemeIcon role="reply" class="size-4" /><span class="hidden sm:inline"
								>{m.engagement_reply()}</span
							>
						</Button>
					{/if}

					<Tip label={readAction}>
						{#snippet trigger(tipProps)}
							<Button
								{...tipProps}
								variant="ghost"
								size="icon-sm"
								aria-label={readAction}
								disabled={engagementAllDisabled || actionInFlight === item.id}
								data-testid={`engagement-mark-read-${item.id}`}
								onclick={() => void setState(item, { read: !isRead })}
							>
								<ThemeIcon role={isRead ? 'mail' : 'check'} class="size-4" />
							</Button>
						{/snippet}
					</Tip>
					<Tip label={followUp ? m.engagement_follow_up_clear() : m.engagement_follow_up_flag()}>
						{#snippet trigger(tipProps)}
							<Button
								{...tipProps}
								variant="ghost"
								size="icon-sm"
								aria-label={followUp
									? m.engagement_follow_up_clear()
									: m.engagement_follow_up_flag()}
								disabled={engagementAllDisabled ||
									actionInFlight === item.id ||
									!workspaceCtx.currentWorkspace?.can_edit}
								data-testid={`engagement-follow-up-${item.id}`}
								onclick={(event) => {
									if (!followUp) pop(event.currentTarget.firstElementChild);
									void setState(item, { follow_up: !followUp });
								}}
							>
								<ThemeIcon role="time" class={followUp ? 'size-4 text-primary' : 'size-4'} />
							</Button>
						{/snippet}
					</Tip>
					{#if (item.can_like && !item.liked) || (item.can_unlike && item.liked)}
						<Button
							variant="ghost"
							size="icon-sm"
							aria-pressed={item.liked}
							aria-label={item.liked ? m.engagement_unlike() : m.engagement_like()}
							disabled={actionInFlight === item.id}
							onclick={(event) => {
								if (!item.liked) pop(event.currentTarget.firstElementChild);
								void queueAction(item, item.liked ? 'unlike' : 'like');
							}}
						>
							<ThemeIcon
								role="favorite"
								class={item.liked ? 'size-4 fill-current text-primary' : 'size-4'}
							/>
						</Button>
					{/if}
					<DropdownMenu.Root>
						<DropdownMenu.Trigger>
							{#snippet child({ props })}
								<Button
									{...props}
									variant="ghost"
									size="icon-sm"
									aria-label={m.engagement_more_item_actions({ author: authorLabel(item) })}
								>
									<ThemeIcon role="more-horizontal" class="size-4" />
								</Button>
							{/snippet}
						</DropdownMenu.Trigger>
						<DropdownMenu.Content align="end" class="w-56">
							<DropdownMenu.Item
								class="min-h-9"
								disabled={actionInFlight === item.id}
								onSelect={() => void setState(item, { archived: !archived })}
							>
								<ThemeIcon role={archived ? 'inbox' : 'archive'} class="size-4" />
								{archived ? m.common_restore() : m.engagement_archive()}
								<DropdownMenu.Shortcut>E</DropdownMenu.Shortcut>
							</DropdownMenu.Item>
							{#if workspaceCtx.currentWorkspace?.can_edit && item.triage && !item.triage.suspected_spam && (item.triage.needs_reply || (item.triage.intent && item.triage.intent !== 'other'))}
								<DropdownMenu.Item
									disabled={Boolean(actionInFlight)}
									reason={actionInFlight ? m.common_saving() : undefined}
									onSelect={() => void dismissLabel(item, 'labels')}
								>
									<ThemeIcon role="tag" class="size-4" />{m.engagement_triage_dismiss()}
								</DropdownMenu.Item>
							{/if}
							{#if workspaceCtx.currentWorkspace?.can_edit && commentReference(workspaceId, item)}
								<DropdownMenu.Item
									class="min-h-9"
									disabled={savingReferenceID === item.id}
									reason={savingReferenceID === item.id ? m.common_saving() : undefined}
									onSelect={() => void saveCommentReference(item)}
									data-testid={`engagement-save-reference-${item.id}`}
								>
									<ThemeIcon role="idea" class="size-4" />{savingReferenceID === item.id
										? m.common_saving()
										: m.create_follow_save_comment()}
								</DropdownMenu.Item>
							{/if}
							{#if item.can_hide && !item.hidden && !isDeleted}
								<DropdownMenu.Item
									class="min-h-9"
									disabled={actionInFlight === item.id}
									onSelect={() => requestProviderAction(item, 'hide')}
								>
									<ThemeIcon role="eye-off" class="size-4" />{m.common_hide()}
								</DropdownMenu.Item>
							{/if}
							{#if canAutomateComment(item) && workspaceCtx.currentWorkspace?.role === 'admin'}
								<DropdownMenu.Item class="min-h-9">
									{#snippet child({ props })}
										<a {...props} href={commentAutomationLink(item)}>
											<ThemeIcon role="repeat" class="size-4" />{m.workflows_comment_automate()}
										</a>
									{/snippet}
								</DropdownMenu.Item>
							{/if}
							{#if (item.can_delete_reply && !isDeleted) || (item.can_delete && !isDeleted)}
								<DropdownMenu.Separator />
							{/if}
							{#if item.can_delete_reply && !isDeleted}
								<DropdownMenu.Item
									variant="destructive"
									class="min-h-9"
									disabled={item.reply_operation_state === 'active' || actionInFlight === item.id}
									onSelect={() => requestProviderAction(item, 'delete_reply')}
								>
									{m.engagement_remove_owner_reply()}
								</DropdownMenu.Item>
							{/if}
							{#if item.can_delete && !isDeleted}
								<DropdownMenu.Item
									variant="destructive"
									class="min-h-9"
									onSelect={() => requestProviderAction(item, 'delete')}
								>
									<ThemeIcon role="delete" class="size-4" />{m.engagement_delete({
										platform: getPlatformName(item.platform)
									})}
								</DropdownMenu.Item>
							{/if}
						</DropdownMenu.Content>
					</DropdownMenu.Root>
				</div>
				<div class="col-span-full min-w-0">
					{#if isDeleted}
						<p class="text-sm text-muted-foreground italic">{m.engagement_deleted_item()}</p>
					{:else}
						{#if item.body.trim()}
							<p
								dir="auto"
								class={[
									'max-w-3xl text-sm leading-6 break-words whitespace-pre-wrap',
									!isActive && 'line-clamp-3',
									'text-foreground'
								]}
							>
								{item.body}
							</p>
						{:else if attachments.length === 0}
							<p class="text-sm text-muted-foreground">
								{item.kind === 'review'
									? m.engagement_rating_only()
									: m.engagement_empty_reply_content()}
							</p>
						{/if}
						{#if item.triage}
							<CommentLabels
								triage={item.triage}
								busy={Boolean(actionInFlight)}
								onclear={workspaceCtx.currentWorkspace?.can_edit
									? () => void dismissLabel(item, 'spam')
									: undefined}
							/>
						{/if}
						{#if attachments.length}
							<div class="mt-2 flex flex-wrap gap-2">
								{#each attachments as attachment, index (`${attachment.url}:${index}`)}
									<Button
										href={attachment.url || attachment.thumbnail}
										target="_blank"
										rel="noreferrer"
										variant="outline"
										size="sm"
									>
										<ThemeIcon role="external-link" class="size-4" />
										{attachment.name || m.engagement_open_attachment()}
									</Button>
								{/each}
							</div>
						{/if}
					{/if}
				</div>
			</div>

			{#if replied || sentReply}
				<div class="mt-2 border-s-2 border-primary/40 ps-3" data-testid="engagement-reply-state">
					<p class="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
						<ThemeIcon role={replied ? 'check' : 'reply'} class="size-3.5" />
						{#if replied}
							<span>{m.engagement_replied()}</span>
							<Tip label={formatFullTimestamp(item.replied_at)}>
								{#snippet trigger(tipProps)}
									<time {...tipProps} tabindex="-1" datetime={item.replied_at}
										>{formatActivityTime(item.replied_at, clock.ms)}</time
									>
								{/snippet}
							</Tip>
						{:else}
							<span role="status">{m.engagement_reply_sending({ account: replyingAs(item) })}</span>
						{/if}
					</p>
					{#if sentReply}
						<p
							dir="auto"
							class="mt-1 line-clamp-2 text-sm leading-5 whitespace-pre-wrap text-foreground/80"
						>
							{sentReply}
						</p>
					{/if}
				</div>
			{/if}

			{#if item.kind === 'comment'}<EngagementAutomation {item} />{/if}
			{#if item.kind === 'review'}
				<EngagementReview {item} />
				{#if item.reply_operation_state === 'active'}<p class="mt-2 text-sm text-muted-foreground">
						{m.engagement_review_reply_busy()}
					</p>{/if}
			{/if}

			{#if replyItemId === item.id}
				<form
					class="mt-2 grid scroll-mb-20 gap-2 sm:scroll-mb-2"
					onsubmit={(event) => {
						event.preventDefault();
						if (replyCanSend(item)) void queueAction(item, 'reply');
					}}
				>
					<Textarea
						bind:value={replyBody}
						placeholder={m.engagement_reply_placeholder()}
						aria-label={m.engagement_reply_placeholder()}
						rows={3}
						required
						onkeydown={(event) => handleReplyKeydown(event, item)}
					/>
					<div class="flex flex-wrap items-center justify-between gap-2">
						<p class="text-xs text-muted-foreground">
							{m.engagement_replying_as({ account: replyingAs(item) })}
							{#if limit !== undefined}
								<span class={replyLength(item) > limit ? 'text-destructive' : ''}>
									· {replyLength(item)}/{limit}</span
								>
							{:else if item.kind === 'review'}
								· {m.engagement_review_reply_bytes({ count: countUTF8Bytes(replyBody.trim()) })}
							{/if}
						</p>
						<div class="flex items-center gap-2">
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onclick={() => {
									replyItemId = '';
									focusRow(item.id);
								}}>{m.common_cancel()}</Button
							>
							<Button
								type="submit"
								size="sm"
								aria-keyshortcuts="Meta+Enter Control+Enter"
								disabled={!replyCanSend(item)}
							>
								{m.engagement_send_reply()}
							</Button>
						</div>
					</div>
				</form>
			{/if}
		</div>
	</article>
{/snippet}

<DestructiveConfirmDialog
	bind:open={confirmDialogOpen}
	title={confirmAction === 'delete_reply'
		? m.engagement_remove_owner_reply()
		: confirmAction === 'delete'
			? m.engagement_delete({ platform: confirmPlatformName })
			: m.common_hide()}
	description={confirmAction === 'delete_reply'
		? m.engagement_remove_owner_reply_description()
		: confirmAction === 'delete'
			? m.engagement_delete_confirm_description({ platform: confirmPlatformName })
			: m.engagement_hide_confirm_description()}
	confirmLabel={confirmAction === 'delete_reply'
		? m.engagement_remove_owner_reply()
		: confirmAction === 'delete'
			? m.engagement_delete({ platform: confirmPlatformName })
			: m.common_hide()}
	onConfirm={confirmProviderAction}
/>
