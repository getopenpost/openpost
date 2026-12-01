<!--
	Direction — Communications / Engagement
	Intent: A scan-first triage queue for people managing replies across several accounts.
	World: Existing OpenPost application shell, typography, controls, and neutral surfaces.
	Density: One compact row per comment; actions appear on hover, focus or the active row.
	Composition: Post groups, newest question first; author, time and text lead, actions follow.
	Responsive: One column at every width; actions stay visible on touch screens.
	Keyboard: j/k move, r replies, e archives, Cmd/Ctrl+Enter sends.
-->
<script lang="ts">
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { formatShortcut } from '#lib/shortcuts.ts';
	import { countPlatformText, countUTF8Bytes, PLATFORM_LIMITS } from '@openpost/platform-text';
	import { page } from '$app/state';
	import EngagementReview from '#lib/components/engagement-review.svelte';
	import EngagementAutomation, {
		canAutomateComment,
		commentAutomationLink
	} from '#lib/components/engagement-automation.svelte';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import {
		accountFeaturesQueryOptions,
		engagementQueryOptions,
		inboxPublicationsQueryOptions,
		inboxQueryKeys,
		workspaceAccountsQueryOptions,
		type EngagementPage
	} from '@openpost/query-catalog';
	import { createInfiniteQuery, createQuery, type InfiniteData } from '@tanstack/svelte-query';
	import { onDestroy, onMount, tick } from 'svelte';
	import { SvelteMap } from 'svelte/reactivity';
	import { accountFilterLabel, accountName } from '#lib/account-filter-label.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { inboxSendOperation } from '#lib/inbox-send-operation.ts';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { queryAPI } from '#lib/query/api.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { featureQueryAPI } from '#lib/query/features.ts';
	import { inboxQueryAPI } from '#lib/query/inbox.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent,
		settleQueryMutationSession,
		type QueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { formatActivityTime, formatFullTimestamp } from '#lib/relative-time.ts';
	import {
		isSubmitShortcut,
		orderTriageThread,
		replyCharacterLimit,
		triageCommand
	} from '#lib/inbox-triage.ts';
	import { formatSocialAccountName, getPlatformKey, getPlatformName } from '#lib/utils.ts';
	import InboxUpdates from '#lib/components/inbox-updates.svelte';
	import InboxCollectionIssues, {
		type CollectionIssue
	} from '#lib/components/inbox-collection-issues.svelte';
	import InboxReadSwitch from '#lib/components/inbox-read-switch.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import CommunicationsNavigation from '#lib/components/communications-navigation.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { showToast as notify } from '#lib/toast.ts';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import * as Select from '#lib/components/ui/select/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';
	import DestinationOptionCombobox from '#lib/components/destination-option-combobox.svelte';
	import { allFeatureEffectiveDisabled, collectiveDisabledReason } from '#lib/feature-disabled.ts';

	type EngagementItem = components['schemas']['EngagementItem'];
	type EngagementSyncState = components['schemas']['EngagementSyncState'];
	type Publication = components['schemas']['PublicationResponse'];
	type SocialAccount = components['schemas']['AccountResponse'];
	type EngagementQueryKey = ReturnType<typeof inboxQueryKeys.engagement>;
	type ProviderAction = 'reply' | 'delete_reply' | 'hide' | 'delete' | 'like' | 'unlike';
	type EngagementMutationScope = {
		session: QueryMutationSession;
		workspaceID: string;
		itemID: string;
		queryKey: EngagementQueryKey;
		unreadOnly: boolean;
		viewKey: string;
	};

	/** The Workspace this instance belongs to; the page remounts it on a switch. */
	let { workspaceId }: { workspaceId: string } = $props();

	let refreshing = $state(false);
	let refreshSequence = 0;
	let unreadOnly = $state(true);
	let archived = $state(false);
	let platformFilter = $state('');
	let kindFilter = $state<'' | 'comment' | 'mention' | 'review'>('');
	let searchInput = $state('');
	let searchQuery = $state('');
	let searchTimer: ReturnType<typeof setTimeout> | undefined;
	let selectedPublication = $state.raw<Publication | null>(null);
	let publicationQuerySearch = $state('');
	let publicationSearchTimer: ReturnType<typeof setTimeout> | undefined;
	let accountFilter = $state('');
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
	let nowMs = $state(Date.now());
	/** Replies sent from this view, shown under their comment until the provider confirms them. */
	const sentReplies = new SvelteMap<string, string>();

	const liveWorkspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const engagementFilters = $derived({
		kind: kindFilter || undefined,
		platform: platformFilter,
		accountId: accountFilter,
		publicationId: publicationFilter,
		search: searchQuery,
		unreadOnly,
		archived,
		limit: 100
	});
	const engagementQuery = createInfiniteQuery(() =>
		engagementQueryOptions(inboxQueryAPI, workspaceId, engagementFilters)
	);
	const accountsQuery = createQuery(() => workspaceAccountsQueryOptions(queryAPI, workspaceId));
	const accounts = $derived(accountsQuery.data ?? []);
	const featuresQuery = createQuery(() =>
		accountFeaturesQueryOptions(
			featureQueryAPI,
			workspaceId,
			accounts.map((account) => account.id)
		)
	);
	const engagementFeatures = $derived(featuresQuery.data ?? []);
	const publicationQuery = createInfiniteQuery(() =>
		inboxPublicationsQueryOptions(inboxQueryAPI, workspaceId, {
			search: publicationQuerySearch,
			limit: 50
		})
	);
	const items = $derived(
		appendUniqueByID(
			[],
			(engagementQuery.data?.pages ?? []).flatMap((page) => page.items ?? [])
		)
	);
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
		appendUniqueByID(
			[],
			(publicationQuery.data?.pages ?? []).flatMap((page) => page.items)
		)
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
	const knownPlatforms = $derived(
		[
			...new Set([
				...items.map((item) => item.platform),
				...accounts.map((account) => account.platform)
			])
		].sort()
	);
	const activeFilterCount = $derived(
		[platformFilter, accountFilter, publicationFilter, archived].filter(Boolean).length
	);
	const confirmPlatformName = $derived(
		confirmItem ? getPlatformName(confirmItem.platform) : m.engagement_heading()
	);
	const filteredSyncStates = $derived(
		syncStates.filter(
			(state) =>
				!['ok', 'pending', 'unsupported'].includes(state.status) &&
				(!kindFilter ||
					!state.feed ||
					state.feed ===
						(kindFilter === 'comment'
							? 'comments'
							: kindFilter === 'mention'
								? 'mentions'
								: 'reviews')) &&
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
				account: syncStateAccount(state),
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
	const emptyTitle = $derived(
		kindFilter === 'review'
			? m.engagement_reviews_empty_title()
			: kindFilter === 'comment'
				? m.engagement_comments_empty_title()
				: m.engagement_empty_title()
	);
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
							? { label: m.analytics_reconnect(), href: '/settings?tab=accounts' }
							: group.kind === 'retry' || group.kind === 'investigate'
								? { label: m.engagement_refresh(), onclick: refresh, disabled: refreshing }
								: undefined
				};
			})
	);
	const groupedItems = $derived.by(() => {
		const groups = new SvelteMap<
			string,
			{ key: string; items: EngagementItem[]; newest: number }
		>();
		for (const item of items) {
			const key =
				item.rendition_id ||
				`${item.social_account_id}:${item.kind || 'comment'}:${item.conversation_remote_id || item.subject?.remote_id || item.id}`;
			const group = groups.get(key) ?? {
				key,
				items: [],
				newest: 0
			};
			group.items.push(item);
			group.newest = Math.max(
				group.newest,
				new Date(item.remote_created_at || item.created_at).getTime() || 0
			);
			groups.set(key, group);
		}
		return [...groups.values()]
			.map((group) => ({ ...group, items: orderTriageThread(group.items) }))
			.toSorted((left, right) => right.newest - left.newest);
	});
	/** The rows in reading order, which j and k walk. */
	const triageOrder = $derived(groupedItems.flatMap((group) => group.items));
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
		return [{ value: '', label: m.engagement_all_posts() }, ...options];
	});

	onMount(() => {
		const interval = window.setInterval(() => (nowMs = Date.now()), 30_000);
		return () => window.clearInterval(interval);
	});
	onDestroy(() => {
		if (publicationSearchTimer) clearTimeout(publicationSearchTimer);
		if (searchTimer) clearTimeout(searchTimer);
	});

	$effect(() => {
		const kind = page.url.searchParams.get('kind');
		const nextKind = kind === 'comment' || kind === 'review' ? kind : '';
		if (kindFilter !== nextKind) kindFilter = nextKind;
	});

	$effect(() => {
		const nextViewKey = engagementViewKey();
		if (nextViewKey === appliedActionViewKey) return;
		appliedActionViewKey = nextViewKey;
		actionRequestSequence += 1;
		actionInFlight = '';
	});

	function searchPublications(search: string) {
		if (publicationSearchTimer) clearTimeout(publicationSearchTimer);
		publicationSearchTimer = setTimeout(() => {
			publicationQuerySearch = search;
			publicationSearchTimer = undefined;
		}, 250);
	}

	function searchInbox(value: string) {
		searchInput = value;
		if (searchTimer) clearTimeout(searchTimer);
		searchTimer = setTimeout(() => {
			searchQuery = value.trim();
			searchTimer = undefined;
		}, 250);
	}

	function selectPublication(value: string) {
		publicationFilter = value;
		selectedPublication = publications.find((publication) => publication.id === value) ?? null;
	}

	function appendUniqueByID<T extends { id: string }>(current: T[], incoming: T[]): T[] {
		return [...new Map([...current, ...incoming].map((item) => [item.id, item])).values()];
	}

	function engagementVisibleAnchor(): { id: string; top: number } | null {
		for (const element of document.querySelectorAll<HTMLElement>('[data-engagement-id]')) {
			const bounds = element.getBoundingClientRect();
			if (bounds.bottom > 0 && bounds.top < window.innerHeight) {
				return { id: element.dataset.engagementId ?? '', top: bounds.top };
			}
		}
		return null;
	}

	function restoreEngagementVisibleAnchor(anchor: { id: string; top: number }) {
		if (!anchor.id) return;
		const element = rowElement(anchor.id);
		if (element) window.scrollBy({ top: element.getBoundingClientRect().top - anchor.top });
	}

	function rowElement(id: string) {
		return document.querySelector<HTMLElement>(`[data-engagement-id="${CSS.escape(id)}"]`);
	}

	async function loadMoreEngagement() {
		const visibleAnchor = engagementVisibleAnchor();
		const result = await engagementQuery.fetchNextPage();
		if (result.isError || !visibleAnchor) return;
		await tick();
		restoreEngagementVisibleAnchor(visibleAnchor);
	}

	async function refresh() {
		if (!workspaceId || engagementAllDisabled) return;
		const view = captureEngagementMutationView('', unreadOnly);
		const sequence = ++refreshSequence;
		refreshing = true;
		const {
			data,
			error: apiError,
			response
		} = await client.POST('/engagement/refresh', {
			body: { workspace_id: view.workspaceID }
		});
		const sessionIsCurrent = settleQueryMutationSession(view.session, response);
		if (sequence === refreshSequence) refreshing = false;
		if (!sessionIsCurrent) return;
		const failed = apiError || data?.status === 'failed';
		const unavailable = data?.status === 'unavailable';
		if (engagementMutationViewIsCurrent(view)) {
			showToast(
				unavailable
					? m.engagement_refresh_unavailable()
					: failed
						? m.engagement_refresh_failed()
						: m.engagement_refresh_queued(),
				failed || unavailable ? 'error' : 'success'
			);
		}
		if (!failed && !unavailable) {
			await reconcileQueryMutation(queryClient, view.session, {
				invalidate: [
					{
						queryKey: inboxQueryKeys.engagementRoot(view.workspaceID),
						refetchType: 'none'
					}
				]
			});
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
			kind: kindFilter || undefined,
			search: searchQuery || undefined,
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
			await reconcileQueryMutation(queryClient, view.session, {
				cancel: [{ queryKey: inboxQueryKeys.engagementRoot(view.workspaceID) }],
				invalidate: [{ queryKey: inboxQueryKeys.engagementRoot(view.workspaceID) }]
			});
			if (engagementMutationViewIsCurrent(view))
				showToast(
					data.updated_count === 1
						? m.engagement_mark_all_read_success_one()
						: m.engagement_mark_all_read_success({ count: data.updated_count }),
					'success'
				);
		} catch {
			if (engagementMutationViewIsCurrent(view)) showToast(m.engagement_action_failed(), 'error');
		} finally {
			if (sequence === actionRequestSequence) actionInFlight = '';
		}
	}

	async function setState(
		item: EngagementItem,
		state: { read?: boolean; archived?: boolean },
		announce = true,
		scope?: EngagementMutationScope
	) {
		const view = scope ?? captureEngagementMutationView(item.id, unreadOnly);
		if (!view.workspaceID || (!scope && engagementAllDisabled)) return false;
		const managesBusyState = scope === undefined;
		const requestSequence = managesBusyState ? ++actionRequestSequence : 0;
		if (managesBusyState && engagementMutationViewIsCurrent(view)) actionInFlight = item.id;
		if (state.archived !== undefined && announce) moveActiveAwayFrom(item.id);
		try {
			const { error: apiError, response } = await client.POST('/engagement/state', {
				body: { workspace_id: view.workspaceID, ids: [item.id], ...state }
			});
			if (!settleQueryMutationSession(view.session, response)) return false;
			const scopeIsCurrent = engagementMutationViewIsCurrent(view);
			if (apiError) {
				if (announce && scopeIsCurrent) showToast(m.engagement_action_failed(), 'error');
				return false;
			}
			const reconciled = await reconcileQueryMutation(queryClient, view.session, {
				cancel: [{ queryKey: inboxQueryKeys.engagementRoot(view.workspaceID) }],
				reconcile: () => {
					// Replying or liking marks an item read without pulling it out from under the person.
					if (state.archived !== undefined || (state.read && view.unreadOnly && announce)) {
						updateEngagementData(view.queryKey, (page) => ({
							...page,
							items: (page.items ?? []).filter((candidate) => candidate.id !== item.id),
							total: Math.max(0, page.total - 1)
						}));
					} else if (state.read !== undefined) {
						updateEngagementData(view.queryKey, (page) => ({
							...page,
							items: (page.items ?? []).map((candidate) =>
								candidate.id === item.id
									? {
											...candidate,
											read_at: state.read ? new Date().toISOString() : undefined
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
			if (announce && engagementMutationViewIsCurrent(view)) {
				const archivedState = state.archived;
				showToast(
					archivedState === true
						? m.engagement_archived_success()
						: archivedState === false
							? m.engagement_restored_success()
							: m.engagement_read_success(),
					'success',
					archivedState === undefined
						? undefined
						: () =>
								void setState(item, { archived: !archivedState }, false).then(
									() => void engagementQuery.refetch()
								)
				);
			}
			return true;
		} finally {
			if (managesBusyState && requestSequence === actionRequestSequence) actionInFlight = '';
		}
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
			if (!engagementMutationViewIsCurrent(scope)) return false;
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
				if (announce && engagementMutationViewIsCurrent(scope)) {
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
			if (item.kind === 'review' && data?.job_id) {
				updateEngagementData(scope.queryKey, (page) => ({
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
				engagementMutationViewIsCurrent(scope) &&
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
						updateEngagementData(scope.queryKey, (page) => ({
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
			const stateUpdated = await setState(item, { read: true }, false, scope);
			if (!stateUpdated) return false;
			const message = actionQueuedMessage(action, item.platform);
			if (announce && message && engagementMutationViewIsCurrent(scope)) {
				showToast(message, 'success');
			}
			return engagementMutationViewIsCurrent(scope);
		} catch {
			if (announce && engagementMutationViewIsCurrent(scope)) {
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
		return JSON.stringify([
			workspaceId,
			platformFilter,
			kindFilter,
			accountFilter,
			publicationFilter,
			searchQuery,
			unreadOnly,
			archived
		]);
	}

	function captureEngagementMutationView(
		itemID: string,
		requestedUnreadOnly: boolean
	): EngagementMutationScope {
		return {
			session: captureQueryMutationSession(),
			workspaceID: workspaceId,
			itemID,
			queryKey: inboxQueryKeys.engagement(workspaceId, engagementFilters),
			unreadOnly: requestedUnreadOnly,
			viewKey: engagementViewKey()
		};
	}

	function engagementMutationViewIsCurrent(view: EngagementMutationScope) {
		return (
			view.workspaceID === liveWorkspaceId &&
			view.viewKey === engagementViewKey() &&
			queryMutationSessionIsCurrent(view.session)
		);
	}

	function updateEngagementData(
		queryKey: ReturnType<typeof inboxQueryKeys.engagement>,
		updatePage: (page: EngagementPage) => EngagementPage
	) {
		queryClient.setQueryData<InfiniteData<EngagementPage, string>>(queryKey, (data) =>
			data ? { ...data, pages: data.pages.map(updatePage) } : data
		);
	}

	function retryReads() {
		if (engagementQuery.isError) void engagementQuery.refetch();
		if (accountsQuery.isError) void accountsQuery.refetch();
		if (featuresQuery.isError) void featuresQuery.refetch();
	}

	function showToast(message: string, tone: 'success' | 'error', undo?: () => void) {
		notify(message, tone, undo ? { actionLabel: m.common_undo(), onAction: undo } : undefined);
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
		if (!item || !scope || scope.itemID !== item.id || !engagementMutationViewIsCurrent(scope)) {
			return { ok: false };
		}
		const completed = await queueAction(item, action, false);
		if (
			confirmItem?.id !== item.id ||
			confirmScope !== scope ||
			!engagementMutationViewIsCurrent(scope)
		) {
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
		void tick().then(() =>
			rowElement(item.id)?.querySelector<HTMLTextAreaElement>('textarea')?.focus()
		);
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
		const account = accounts.find((candidate) => candidate.id === item.social_account_id);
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
		return accounts.find((candidate) => candidate.id === item.social_account_id);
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
		return (
			publication.title ||
			publication.source_text?.slice(0, 80) ||
			m.engagement_untitled_publication()
		);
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
					? m.engagement_activity_mentions()
					: count > 1
						? m.engagement_comment_count({ count })
						: '';
		return [name, getPlatformName(firstItem.platform), activity].filter(Boolean).join(' · ');
	}

	function syncStateAccount(state: EngagementSyncState) {
		return accounts.find((account) => account.id === state.social_account_id);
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
	<title>{m.communications_navigation()} · {appBranding.profile.display_name}</title>
</svelte:head>

<svelte:window onkeydown={handleTriageKey} />

<PageContainer
	title={m.communications_navigation()}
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
					{m.engagement_mark_all_read()}
				</Button>
			{/if}
			<Tip label={m.engagement_refresh()}>
				{#snippet trigger(tipProps)}
					<Button
						{...tipProps}
						variant="outline"
						size="icon-sm"
						class="hidden sm:inline-flex"
						aria-label={m.engagement_refresh()}
						onclick={refresh}
						disabled={refreshing || !workspaceId || engagementAllDisabled}
						data-testid="engagement-refresh"
					>
						<ThemeIcon
							role="refresh"
							class={refreshing ? 'size-4 animate-spin motion-reduce:animate-none' : 'size-4'}
						/>
					</Button>
				{/snippet}
			</Tip>
			<DropdownMenu.Root>
				<Tip label={m.common_more_actions()}>
					{#snippet trigger(tipProps)}
						<DropdownMenu.Trigger {...tipProps}>
							{#snippet child({ props })}
								<Button
									{...props}
									variant="outline"
									size="icon-sm"
									class="sm:hidden"
									aria-label={m.engagement_more_actions()}
								>
									<ThemeIcon role="more-horizontal" class="size-4" />
								</Button>
							{/snippet}
						</DropdownMenu.Trigger>
					{/snippet}
				</Tip>
				<DropdownMenu.Content align="end" class="w-60">
					{#if matchingTotal > 0}
						<DropdownMenu.Item
							class="min-h-11"
							disabled={!workspaceCtx.currentWorkspace?.can_edit || Boolean(actionInFlight)}
							onSelect={() => void markAllMatchingRead()}
						>
							<ThemeIcon role="check" class="size-4" />{m.engagement_mark_all_read()}
						</DropdownMenu.Item>
					{/if}
					<DropdownMenu.Item
						class="min-h-11"
						disabled={refreshing || engagementAllDisabled}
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
		<div class="space-y-3">
			<CommunicationsNavigation
				active={kindFilter === 'comment' ? 'comments' : kindFilter === 'review' ? 'reviews' : 'all'}
			/>
			<div class="flex min-w-0 flex-wrap items-center gap-2">
				<div class="relative min-w-0 flex-1 basis-36 sm:max-w-72">
					<Input
						type="search"
						value={searchInput}
						oninput={(event) => searchInbox(event.currentTarget.value)}
						placeholder={m.engagement_search_placeholder()}
						aria-label={m.engagement_search_placeholder()}
						class="h-11 sm:h-9 [&::-webkit-search-cancel-button]:hidden {searchInput ? 'pe-9' : ''}"
						data-testid="engagement-search"
					/>
					{#if searchInput}
						<Tip label={m.posts_clear_search()}>
							{#snippet trigger(tipProps)}
								<Button
									{...tipProps}
									type="button"
									variant="ghost"
									size="icon-sm"
									class="absolute end-1 top-1/2 size-7 -translate-y-1/2 text-muted-foreground hover:text-foreground"
									aria-label={m.posts_clear_search()}
									onclick={() => searchInbox('')}
								>
									<ThemeIcon role="close" class="size-3.5" />
								</Button>
							{/snippet}
						</Tip>
					{/if}
				</div>
				<InboxReadSwitch {unreadOnly} onchange={(next) => (unreadOnly = next)} />
				<Popover.Root>
					<Popover.Trigger>
						{#snippet child({ props })}
							<Button
								{...props}
								variant="outline"
								class="h-11 max-sm:min-w-11 max-sm:px-3 sm:h-9"
								aria-label={activeFilterCount
									? m.engagement_filter_button_active({ count: activeFilterCount })
									: m.engagement_filter_button()}
							>
								<ThemeIcon role="filter" class="size-4" />
								<span class="max-sm:sr-only">{m.engagement_filter_button()}</span>
								{#if activeFilterCount}
									<span
										class="min-w-5 rounded-full bg-muted px-1.5 text-xs text-foreground tabular-nums"
										aria-hidden="true">{activeFilterCount}</span
									>
								{/if}
							</Button>
						{/snippet}
					</Popover.Trigger>
					<Popover.Content align="start" class="w-80 max-w-[calc(100vw-1rem)]">
						<div class="grid gap-3">
							<div class="grid gap-1.5">
								<span
									class="text-xs font-medium text-muted-foreground"
									id="engagement-platform-label">{m.engagement_filter_platform()}</span
								>
								<Select.Root
									type="single"
									value={platformFilter || 'all'}
									onValueChange={(value) => {
										platformFilter = value === 'all' ? '' : value;
										const selectedAccount = accounts.find(
											(account) => account.id === accountFilter
										);
										if (
											selectedAccount &&
											platformFilter &&
											selectedAccount.platform !== platformFilter
										) {
											accountFilter = '';
										}
									}}
								>
									<Select.Trigger
										class="h-11 w-full text-sm sm:h-9"
										aria-labelledby="engagement-platform-label"
									>
										{platformFilter
											? getPlatformName(platformFilter)
											: m.engagement_all_platforms()}
									</Select.Trigger>
									<Select.Content>
										<Select.Item value="all">{m.engagement_all_platforms()}</Select.Item>
										{#each knownPlatforms as provider (provider)}
											<Select.Item value={provider}>{getPlatformName(provider)}</Select.Item>
										{/each}
									</Select.Content>
								</Select.Root>
							</div>
							<div class="grid gap-1.5">
								<span class="text-xs font-medium text-muted-foreground"
									>{m.engagement_filter_account()}</span
								>
								<Select.Root
									type="single"
									value={accountFilter || 'all'}
									onValueChange={(value) => (accountFilter = value === 'all' ? '' : value)}
								>
									<Select.Trigger
										class="h-11 w-full text-sm sm:h-9"
										aria-label={accountFilterLabel(
											accounts.find((account) => account.id === accountFilter)
										)}
									>
										{#if accountFilter}
											{@const selectedAccount = accounts.find(
												(account) => account.id === accountFilter
											)}
											{#if selectedAccount}
												<SocialAccountIdentity
													name={accountName(selectedAccount)}
													platform={selectedAccount.platform}
													avatarUrl={selectedAccount.account_avatar_url}
													size="sm"
												/>
											{:else}
												{m.engagement_all_accounts()}
											{/if}
										{:else}
											{m.engagement_all_accounts()}
										{/if}
									</Select.Trigger>
									<Select.Content class="w-72 max-w-[calc(100vw-1rem)]">
										<Select.Item value="all" class="min-h-11">
											{m.engagement_all_accounts()}
										</Select.Item>
										{#each accounts.filter((account) => !platformFilter || account.platform === platformFilter) as account (account.id)}
											<Select.Item value={account.id} class="min-h-12 py-2">
												<SocialAccountIdentity
													name={accountName(account)}
													platform={account.platform}
													avatarUrl={account.account_avatar_url}
												/>
											</Select.Item>
										{/each}
									</Select.Content>
								</Select.Root>
							</div>
							<div class="grid gap-1.5">
								<label
									for="engagement-publication-filter"
									class="text-xs font-medium text-muted-foreground"
									>{m.engagement_filter_post()}</label
								>
								<DestinationOptionCombobox
									id="engagement-publication-filter"
									value={publicationFilter}
									label={m.engagement_all_posts()}
									placeholder={m.engagement_all_posts()}
									searchPlaceholder={m.engagement_search_posts()}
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
							<Tip label={m.engagement_archive_help()}>
								{#snippet trigger(tipProps)}
									<label
										{...tipProps}
										tabindex="-1"
										class="flex min-h-11 items-center gap-2 border-t pt-2 text-sm sm:min-h-9"
									>
										<Checkbox bind:checked={archived} />
										{m.engagement_archived()}
									</label>
								{/snippet}
							</Tip>
						</div>
					</Popover.Content>
				</Popover.Root>
				<Button
					href="/grow"
					variant="ghost"
					size="sm"
					class="ms-auto hidden h-11 sm:inline-flex sm:h-9"
					data-testid="inbox-find-people"
				>
					<ThemeIcon role="users" class="size-4" />
					{m.grow_find_people()}
				</Button>
			</div>
		</div>
	{/snippet}

	<div class="space-y-4">
		<InboxUpdates
			{workspaceId}
			view="comments"
			viewKey={JSON.stringify([
				platformFilter,
				accountFilter,
				publicationFilter,
				searchQuery,
				unreadOnly,
				archived
			])}
		/>
		{#if backgroundError}
			<InlineNotice tone="error" message={backgroundError}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={retryReads}>{m.common_retry()}</Button>
				{/snippet}
			</InlineNotice>
		{/if}

		{#if showEngagementDisabledNotice}
			<div data-testid="engagement-disabled-notice">
				<InlineNotice
					tone="warning"
					message={m.engagement_feature_disabled_notice()}
					class="flex-col items-stretch sm:flex-row sm:items-center"
				>
					{#snippet actions()}
						<Button
							href="/settings?tab=accounts"
							variant="outline"
							size="sm"
							data-testid="engagement-disabled-recovery">{m.feature_disabled_open_details()}</Button
						>
					{/snippet}
					{#if engagementReason}
						<p class="mt-1 text-xs leading-5" data-testid="engagement-disabled-reason">
							{engagementReason}
						</p>
					{/if}
				</InlineNotice>
			</div>
		{/if}
		{#if error && !engagementAllDisabled}
			<InlineNotice tone="error" message={error}>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => void engagementQuery.refetch()}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{:else if engagementEmptyIsFeatureDisabled}
			<EmptyState
				themeIconRole="communications"
				title={m.engagement_feature_disabled_title()}
				actionLabel={m.feature_disabled_open_details()}
				actionHref="/settings?tab=accounts"
				variant="muted"
			/>
			{#if engagementReason}
				<p
					class="mt-3 text-xs leading-5 text-muted-foreground"
					data-testid="engagement-disabled-reason"
				>
					{engagementReason}
				</p>
			{/if}
		{:else if engagementQuery.data && items.length === 0 && !error}
			{#if accounts.length === 0}
				<EmptyState
					themeIconRole="communications"
					title={m.engagement_empty_title()}
					actionLabel={m.analytics_no_accounts_action()}
					actionHref="/settings?tab=accounts"
					variant="muted"
				/>
			{:else if searchQuery}
				<EmptyState
					themeIconRole="communications"
					title={m.engagement_search_empty_title({ query: searchQuery })}
					actionLabel={m.engagement_search_clear()}
					onAction={() => {
						searchInput = '';
						searchQuery = '';
					}}
					variant="muted"
				/>
			{:else if unreadOnly}
				<EmptyState
					themeIconRole="communications"
					title={m.engagement_empty_unread_title()}
					actionLabel={m.engagement_empty_show_all()}
					onAction={() => (unreadOnly = false)}
					variant="muted"
				/>
			{:else}
				<EmptyState themeIconRole="communications" title={emptyTitle} variant="muted" />
			{/if}
		{:else if items.length > 0}
			<div
				class="space-y-3 transition-opacity"
				class:opacity-70={loading}
				aria-busy={loading || loadingMore}
			>
				{#each groupedItems as group (group.key)}
					{@const firstItem = group.items[0]}
					{@const groupAccount = accountFor(firstItem)}
					<section
						class="overflow-hidden rounded-lg border bg-card"
						aria-label={firstItem.publication_title || undefined}
					>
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
								<h2 class="truncate text-sm font-medium">
									{firstItem.publication_title ||
										firstItem.publication_excerpt ||
										(firstItem.kind === 'review'
											? m.engagement_review_context()
											: firstItem.kind === 'mention'
												? m.engagement_mention_context()
												: m.engagement_untitled_publication())}
								</h2>
								<p class="truncate text-xs text-muted-foreground">
									<bdi>{groupMeta(firstItem, group.items.length)}</bdi>
								</p>
							</div>
							{#if firstItem.provider_post_url}
								<Tip
									label={m.engagement_open_provider({
										platform: getPlatformName(firstItem.platform)
									})}
								>
									{#snippet trigger(tipProps)}
										<Button
											{...tipProps}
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
									{/snippet}
								</Tip>
							{/if}
						</header>
						<div class="divide-y">
							{#each group.items as item (item.id)}
								{@render engagementRow(item, group.items)}
							{/each}
						</div>
					</section>
				{/each}
			</div>
			{#if pageError}
				<InlineNotice tone="error" message={pageError}>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={() => void loadMoreEngagement()}>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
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
	{@const isDeleted = hasTimestamp(item.deleted_at)}
	{@const isActive = activeItemId === item.id}
	{@const isChild = siblings.some((candidate) => candidate.remote_id === item.parent_remote_id)}
	{@const attachments = item.attachments ?? []}
	{@const sentReply = sentReplies.get(item.id)}
	{@const replied = hasTimestamp(item.replied_at)}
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
				<Tip label={m.inbox_read_filter_unread()}>
					{#snippet trigger(tipProps)}
						<span
							{...tipProps}
							tabindex="-1"
							class="absolute -start-0.5 -top-0.5 size-2.5 rounded-full border-2 border-card bg-primary"
							aria-hidden="true"
						></span>
					{/snippet}
				</Tip>
			{/if}
		</div>
		<div class="min-w-0 flex-1">
			<div class="flex min-h-8 min-w-0 items-center gap-x-2">
				<h3 class={['truncate text-sm', isRead ? 'font-medium' : 'font-semibold']}>
					{authorLabel(item)}
				</h3>
				{#if item.author_handle && item.author_handle !== authorLabel(item)}
					<span class="hidden truncate text-xs text-muted-foreground sm:inline">
						{item.author_handle}
					</span>
				{/if}
				<!-- Phones show the time under the text so the author's name keeps its room. -->
				<Tip label={formatFullTimestamp(time)}>
					{#snippet trigger(tipProps)}
						<time
							{...tipProps}
							tabindex="-1"
							datetime={time}
							class="hidden shrink-0 text-xs text-muted-foreground sm:inline"
						>
							{formatActivityTime(time, nowMs)}
						</time>
					{/snippet}
				</Tip>
				{#if hasTimestamp(item.edited_at) && !isDeleted}
					<span class="shrink-0 text-xs text-muted-foreground">{m.engagement_edited()}</span>
				{/if}
				<div
					class={[
						'ms-auto flex shrink-0 items-center gap-0.5 transition-opacity motion-reduce:transition-none',
						'sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100 sm:has-[[data-state=open]]:opacity-100 [@media(pointer:coarse)]:opacity-100',
						isActive && 'sm:opacity-100'
					]}
				>
					{#if item.can_reply && !isDeleted}
						<Tip label={m.engagement_reply()} shortcut={formatShortcut('r')}>
							{#snippet trigger(tipProps)}
								<Button
									{...tipProps}
									variant="ghost"
									size="sm"
									aria-keyshortcuts="r"
									aria-label={m.engagement_reply()}
									aria-expanded={replyItemId === item.id}
									onclick={() => openReply(item)}
								>
									<ThemeIcon role="reply" class="size-4" /><span class="hidden sm:inline"
										>{m.engagement_reply()}</span
									>
								</Button>
							{/snippet}
						</Tip>
					{/if}
					{#if (item.can_like && !item.liked) || (item.can_unlike && item.liked)}
						<Tip label={item.liked ? m.engagement_unlike() : m.engagement_like()}>
							{#snippet trigger(tipProps)}
								<Button
									{...tipProps}
									variant="ghost"
									size="icon-sm"
									aria-pressed={item.liked}
									aria-label={item.liked ? m.engagement_unlike() : m.engagement_like()}
									disabled={actionInFlight === item.id}
									onclick={() => void queueAction(item, item.liked ? 'unlike' : 'like')}
								>
									<ThemeIcon
										role="favorite"
										class={item.liked ? 'size-4 fill-current text-primary' : 'size-4'}
									/>
								</Button>
							{/snippet}
						</Tip>
					{/if}
					<DropdownMenu.Root>
						<Tip label={m.common_more_actions()}>
							{#snippet trigger(tipProps)}
								<DropdownMenu.Trigger {...tipProps}>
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
							{/snippet}
						</Tip>
						<DropdownMenu.Content align="end" class="w-56">
							{#if !isRead}
								<DropdownMenu.Item
									class="min-h-9"
									disabled={actionInFlight === item.id}
									onSelect={() => void setState(item, { read: true })}
								>
									<ThemeIcon role="check" class="size-4" />{m.engagement_mark_read()}
								</DropdownMenu.Item>
							{/if}
							<DropdownMenu.Item
								class="min-h-9"
								disabled={actionInFlight === item.id}
								onSelect={() => void setState(item, { archived: !archived })}
							>
								<ThemeIcon role={archived ? 'inbox' : 'archive'} class="size-4" />
								{archived ? m.engagement_restore() : m.engagement_archive()}
								<DropdownMenu.Shortcut>E</DropdownMenu.Shortcut>
							</DropdownMenu.Item>
							{#if item.can_hide && !item.hidden && !isDeleted}
								<DropdownMenu.Item
									class="min-h-9"
									disabled={actionInFlight === item.id}
									onSelect={() => requestProviderAction(item, 'hide')}
								>
									<ThemeIcon role="eye-off" class="size-4" />{m.engagement_hide()}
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
			</div>
			{#if isDeleted}
				<p class="text-sm text-muted-foreground italic">{m.engagement_deleted_item()}</p>
			{:else}
				{#if item.body.trim()}
					<p
						dir="auto"
						class={[
							'max-w-3xl text-sm leading-6 break-words whitespace-pre-wrap',
							!isActive && 'line-clamp-3',
							isRead && 'text-foreground/80'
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

			<Tip label={formatFullTimestamp(time)}>
				{#snippet trigger(tipProps)}
					<time
						{...tipProps}
						tabindex="-1"
						datetime={time}
						class="mt-1 block text-xs text-muted-foreground sm:hidden"
						aria-hidden="true"
					>
						{formatActivityTime(time, nowMs)}
					</time>
				{/snippet}
			</Tip>
			{#if replied || sentReply}
				<div class="mt-2 border-s-2 border-primary/40 ps-3" data-testid="engagement-reply-state">
					<p class="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
						<ThemeIcon role={replied ? 'check' : 'reply'} class="size-3.5" />
						{#if replied}
							<span>{m.engagement_replied()}</span>
							<Tip label={formatFullTimestamp(item.replied_at)}>
								{#snippet trigger(tipProps)}
									<time {...tipProps} tabindex="-1" datetime={item.replied_at}
										>{formatActivityTime(item.replied_at, nowMs)}</time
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
					class="mt-2 grid gap-2"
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
							<Tip label={m.engagement_send_reply()} shortcut={formatShortcut('mod+enter')}>
								{#snippet trigger(tipProps)}
									<Button
										{...tipProps}
										type="submit"
										size="sm"
										aria-keyshortcuts="Meta+Enter Control+Enter"
										disabled={!replyCanSend(item)}
									>
										{m.engagement_send_reply()}
									</Button>
								{/snippet}
							</Tip>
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
			: m.engagement_hide()}
	description={confirmAction === 'delete_reply'
		? m.engagement_remove_owner_reply_description()
		: confirmAction === 'delete'
			? m.engagement_delete_confirm_description({ platform: confirmPlatformName })
			: m.engagement_hide_confirm_description()}
	confirmLabel={confirmAction === 'delete_reply'
		? m.engagement_remove_owner_reply()
		: confirmAction === 'delete'
			? m.engagement_delete({ platform: confirmPlatformName })
			: m.engagement_hide()}
	onConfirm={confirmProviderAction}
/>
