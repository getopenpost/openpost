<script lang="ts">
	import PageLoading from '#lib/components/page-loading.svelte';
	import { z } from 'zod';
	import { countPlatformText, countUTF8Bytes, PLATFORM_LIMITS } from '@openpost/platform-text';
	import { page } from '$app/state';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { PHONE_LAYOUT } from '@openpost/ui/hooks/is-mobile.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import {
		engagementDetailQueryOptions,
		engagementQueryOptions,
		inboxPublicationsQueryOptions,
		inboxQueryKeys,
		type CommentTriageFilter,
		type EngagementPage
	} from '@openpost/query-catalog';
	import { createInfiniteQuery, createQuery } from '@tanstack/svelte-query';
	import { onDestroy, tick, untrack } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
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
	import { formatFullTimestamp } from '#lib/relative-time.ts';
	import { replyCharacterLimit, triageCommand } from '#lib/inbox-triage.ts';
	import { formatSocialAccountName, getPlatformKey, getPlatformName } from '#lib/utils.ts';
	import CommentLabelFilter from './comment-label-filter.svelte';
	import EngagementConversation, { type SentReply } from './engagement-conversation.svelte';
	import ReplyWatch from './reply-watch.svelte';
	import { unresolvedReplyReason, type UnresolvedReply } from './unresolved-reply.ts';
	import CommunicationsNavigation from '../communications-navigation.svelte';
	import InboxActions from '../inbox-actions.svelte';
	import InboxPanes from '../inbox-panes.svelte';
	import InboxRow from '../inbox-row.svelte';
	import { KeptMap, keptText } from '#lib/kept-map.svelte.ts';
	import InboxShortcuts from '../inbox-shortcuts.svelte';
	import InboxToolbar from '../inbox-toolbar.svelte';
	import ReplyBar from '../reply-bar.svelte';
	import UndoNotice from '../undo-notice.svelte';
	import InboxUpdates from '#lib/components/inbox-updates.svelte';
	import type { CollectionIssue } from '#lib/components/inbox-collection-issues.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyPicture from '#lib/components/empty-picture.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import { showToast as notify } from '#lib/toast.ts';
	import { goto } from '$app/navigation';
	import { commentReference } from '#lib/scratchpad/save-reference.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { referenceSaver } from '#lib/scratchpad/client.ts';
	import DestructiveConfirmDialog from '#lib/components/destructive-confirm-dialog.svelte';
	import type { DestructiveActionOutcome } from '#lib/destructive-action-outcome.ts';
	import { Button } from '@openpost/ui/components/button';
	import DestinationOptionCombobox from '#lib/components/destination-option-combobox.svelte';
	import {
		accountToReconnect,
		allFeatureEffectiveDisabled,
		collectiveDisabledReason
	} from '#lib/feature-disabled.ts';
	import {
		adjustUnread,
		fetchKeepingScroll,
		focusReply,
		focusReturningRow,
		focusIsInInbox,
		focusRow,
		hasTimestamp,
		inboxAccounts,
		accountName,
		reconnectToReply,
		inboxRefresh,
		inboxSelection,
		inboxUndo,
		initialInboxFilters,
		neighbour,
		type InboxFilters,
		inboxViewGuard,
		knownPlatforms,
		relativeClock,
		updateInfinitePages,
		type InboxView
	} from '../inbox-shared.svelte.ts';
	import { inboxPerson } from '../people/inbox-person.svelte.ts';
	import { remembersPeople } from '../people/person-text.ts';
	import PersonAside from '../people/person-aside.svelte';
	import PersonDrawer from '../people/person-drawer.svelte';
	import { personNotes } from '../people/person-notes.svelte.ts';
	import PersonStrip from '../people/person-strip.svelte';
	import InboxFeatureDisabled from '../inbox-feature-disabled.svelte';
	import InboxRetryNotice from '../inbox-retry-notice.svelte';

	type EngagementItem = components['schemas']['EngagementItem'];
	const FOLLOW_UP_VIEW = 'follow-up';
	type EngagementSyncState = components['schemas']['EngagementSyncState'];
	type Publication = components['schemas']['PublicationResponse'];
	type SocialAccount = components['schemas']['AccountResponse'];
	type EngagementQueryKey = ReturnType<typeof inboxQueryKeys.engagement>;
	type ProviderAction = 'reply' | 'delete_reply' | 'hide' | 'delete' | 'like' | 'unlike';
	type StateChange = { read?: boolean; archived?: boolean; follow_up?: boolean };
	type EngagementMutationScope = InboxView & { itemID: string; queryKey: EngagementQueryKey };

	/** The Workspace this instance belongs to; the page remounts it on a switch. */
	let { workspaceId }: { workspaceId: string } = $props();

	// The follow-up view lives in the URL so it survives a reload. It shows read items too,
	// since people usually flag a question while reading it.
	const followUpOnly = $derived(page.url.searchParams.get('view') === FOLLOW_UP_VIEW);
	/** A post's own page links here for everything said about it, answered or not. */
	const linkedPost = untrack(() => page.url.searchParams.get('post') ?? '');
	let mainFilters = $state.raw({ ...initialInboxFilters, unreadOnly: !linkedPost });
	const filters = $derived(followUpOnly ? { ...mainFilters, unreadOnly: false } : mainFilters);
	const {
		platform: platformFilter,
		accountId: accountFilter,
		archived,
		unreadOnly
	} = $derived(filters);
	const feeds = [
		{
			kind: 'comment',
			id: 'comments',
			emptyTitle: m.engagement_comments_empty_title,
			emptyDescription: m.engagement_comments_empty_body
		},
		{
			kind: 'mention',
			id: 'mentions',
			emptyTitle: m.inbox_mentions_empty_title,
			emptyDescription: m.inbox_mentions_empty_body
		},
		{
			kind: 'review',
			id: 'reviews',
			emptyTitle: m.engagement_reviews_empty_title,
			emptyDescription: m.engagement_reviews_empty_body
		}
	] as const;
	const feed = $derived(feeds.find(({ kind }) => kind === page.url.searchParams.get('kind')));
	const kindFilter = $derived(feed?.kind);
	const includesComments = $derived(!kindFilter || kindFilter === 'comment');
	let searchQuery = $state('');
	let selectedPublication = $state.raw<Publication | null>(null);
	/** Names a filtered post the picker has not loaded. */
	let filteredPostTitle = $state('');
	let publicationQuerySearch = $state('');
	let publicationFilter = $state(linkedPost);
	let publicationPickerOpened = $state(false);
	const sentReply: z.ZodType<SentReply> = z.object({
		text: z.string(),
		jobId: z.string().optional(),
		platform: z.string().optional(),
		state: z.enum(['sending', 'sent', 'failed'])
	});
	function keptMap<Value>(
		name: string,
		schema: z.ZodType<Value>,
		keep?: (value: Value) => boolean
	) {
		return new KeptMap(
			untrack(() => workspaceId),
			`engagement:${name}`,
			schema,
			keep
		);
	}
	/** Requests in flight by item, so one slow answer never holds up the next conversation. */
	const busy = new SvelteSet<string>();
	let markingAll = $state(false);
	let confirmItem = $state.raw<EngagementItem | null>(null);
	let confirmScope = $state.raw<EngagementMutationScope | null>(null);
	let confirmAction = $state<'hide' | 'delete' | 'delete_reply'>('delete');
	let confirmDialogOpen = $state(false);
	const clock = relativeClock();
	const canEdit = $derived(Boolean(workspaceCtx.currentWorkspace?.can_edit));
	/** Words not sent yet, kept per conversation while the person moves around or the tab reloads. */
	const drafts = keptMap('replies', keptText, (text) => Boolean(text.trim()));
	/** A reply on its way is watched again after a reload, so a refusal still brings its words back. */
	const sentReplies = keptMap('sending', sentReply, (reply) => reply.state === 'sending');
	const answered = new Map<string, EngagementItem>();
	const sendErrors = keptMap('not-sent', keptText);
	/** The unsent reply, by job, whose words went back to the field. The thread leaves it out meanwhile. */
	const recovered = keptMap('recovered', keptText);
	/** Items changed here. They leave the list once they no longer fit the view. */
	const touched = new SvelteSet<string>();
	/** Changes on their way to the server. They win over a list that was read before they landed. */
	const saving = new SvelteMap<string, Partial<EngagementItem>>();
	let cleared = $state(0);
	let shortcutsOpen = $state(false);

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
	/** Unread is empty on the first visit too, and "all caught up" is wrong for an inbox that never had anything. */
	const unreadIsEmpty = $derived(
		unreadOnly && cleared === 0 && engagementQuery.data?.pages[0]?.total === 0
	);
	const readItemsQuery = createInfiniteQuery(() => ({
		...engagementQueryOptions(inboxQueryAPI, workspaceId, {
			...engagementFilters,
			unreadOnly: false
		}),
		enabled: Boolean(workspaceId) && unreadIsEmpty
	}));
	const neverHadItems = $derived(unreadIsEmpty && readItemsQuery.data?.pages[0]?.total === 0);
	const inboxAccountState = inboxAccounts(() => workspaceId);
	const { accountsQuery, featuresQuery } = inboxAccountState;
	const accounts = $derived(inboxAccountState.accounts);
	const engagementFeatures = $derived(inboxAccountState.features);
	const viewGuard = inboxViewGuard(() => workspaceId, engagementViewKey);
	const refreshState = inboxRefresh('engagement', viewGuard, showToast);
	const publicationQuery = createInfiniteQuery(() => ({
		...inboxPublicationsQueryOptions(inboxQueryAPI, workspaceId, {
			search: publicationQuerySearch,
			limit: 50
		}),
		enabled:
			Boolean(workspaceId) &&
			(publicationPickerOpened || Boolean(publicationQuerySearch) || Boolean(publicationFilter))
	}));
	const items = $derived(
		uniqueByID((engagementQuery.data?.pages ?? []).flatMap((page) => page.items ?? []))
			.map((item) => (saving.has(item.id) ? { ...item, ...saving.get(item.id) } : item))
			.filter((item) => !touched.has(item.id) || fitsView(item))
	);
	const selection = inboxSelection('item', () => items);
	const detailQuery = createQuery(() =>
		engagementDetailQueryOptions(inboxQueryAPI, workspaceId, selection.id)
	);
	const detail = $derived(
		detailQuery.data?.item?.id === selection.id ? detailQuery.data : undefined
	);
	const active = $derived(selection.item ?? detail?.item);
	const people = inboxPerson({
		workspaceId: () => workspaceId,
		source: () =>
			active?.author_remote_id && !active.is_ours && remembersPeople(active.platform)
				? { itemId: active.id }
				: undefined,
		open: (moment) => {
			if (moment.conversation_id) return false;
			selection.open(moment.id);
			return true;
		}
	});
	const notes = personNotes(untrack(() => workspaceId));
	const noteLabel = $derived(
		canEdit && people.person
			? people.person.note
				? m.scratchpad_edit()
				: m.people_note_add()
			: undefined
	);
	/** The last reply here when it did not go out, on any computer. */
	const unresolved = $derived(
		selection.id && !sentReplies.has(selection.id) ? detail?.unresolved_reply : undefined
	);
	const unresolvedInField = $derived.by(() => {
		const draft = selection.id ? drafts.get(selection.id)?.trim() : '';
		if (!unresolved || !draft) return false;
		return draft === unresolved.body.trim() || recovered.get(selection.id) === unresolved.job_id;
	});
	const undo = inboxUndo();
	// Another tab or view is another queue: it starts at its own first conversation.
	const viewName = $derived(`${kindFilter}|${followUpOnly}|${unreadOnly}`);
	let shownView = untrack(() => viewName);
	$effect.pre(() => {
		if (viewName === shownView) return;
		shownView = viewName;
		untrack(() => {
			touched.clear();
			selection.reset();
		});
	});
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
	/**
	 * With nobody to hear from, filters have nothing behind them. What
	 * arrived before the last account left still does, and so does a view in use.
	 */
	const nothingHere = $derived(
		Boolean(accountsQuery.data && engagementQuery.data) &&
			accounts.length === 0 &&
			items.length === 0 &&
			!feed &&
			!publicationFilter &&
			!triageFilter &&
			JSON.stringify(filters) === JSON.stringify(initialInboxFilters)
	);
	const initialLoading = $derived(
		Boolean(workspaceId) &&
			((engagementQuery.isPending && !engagementQuery.data) ||
				(unreadIsEmpty && readItemsQuery.isLoading) ||
				(accountsQuery.isPending && !accountsQuery.data) ||
				(accounts.length > 0 && featuresQuery.isPending && !featuresQuery.data)) &&
			!error
	);
	const engagementAllDisabled = $derived(
		accounts.length > 0 && allFeatureEffectiveDisabled(engagementFeatures, 'engagement')
	);
	const engagementReconnect = $derived.by(() => {
		const account = accountToReconnect(accounts, engagementFeatures, 'engagement');
		return account && { id: account.id, message: reconnectToReply(account) };
	});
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
	const matchingTotal = $derived(items.length ? (engagementQuery.data?.pages[0]?.total ?? 0) : 0);
	const emptyTitle = $derived(feed?.emptyTitle() ?? m.engagement_empty_title());
	const emptyDescription = $derived(
		feed?.emptyDescription() ?? m.engagement_empty_connected_body()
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
					accountId: state.social_account_id,
					name: group.account ? accountName(group.account) : getPlatformName(group.platform),
					platform: group.platform,
					avatarUrl: group.account?.account_avatar_url,
					title: recoveryRecommendation(group.kind, group.states.length),
					// Reconnecting is the whole message; the provider's wording would repeat it.
					detail: group.kind === 'reconnect' ? undefined : syncStateMessage(state),
					action:
						group.kind === 'reconnect'
							? {
									label: m.common_reconnect_account(),
									href: `/settings?tab=accounts&account_id=${encodeURIComponent(state.social_account_id)}`
								}
							: group.kind === 'retry' || group.kind === 'investigate'
								? { label: m.engagement_refresh(), onclick: refresh, disabled: refreshState.busy }
								: undefined
				};
			})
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
		if (publicationFilter && !options.some((option) => option.value === publicationFilter))
			options.unshift({
				value: publicationFilter,
				label: filteredPostTitle || m.common_untitled_post()
			});
		return [{ value: '', label: m.common_all_posts() }, ...options];
	});

	// Keep the queue topped up while it is being cleared.
	$effect(() => {
		if (!nextCursor || loadingMore || engagementQuery.isError) return;
		const index = items.findIndex((item) => item.id === selection.id);
		if (items.length === 0 || (index >= 0 && index >= items.length - 5))
			void engagementQuery.fetchNextPage();
	});
	// The next thread is ready before it is asked for.
	createQuery(() =>
		engagementDetailQueryOptions(
			inboxQueryAPI,
			workspaceId,
			neighbour(items, selection.id)?.id ?? ''
		)
	);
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

	/** A different list starts at its own top. */
	function resetView() {
		touched.clear();
		selection.close();
	}

	function changeFilters(next: InboxFilters) {
		resetView();
		if (next.search !== filters.search) searchInbox(next.search.trim());
		mainFilters = followUpOnly ? { ...next, unreadOnly: mainFilters.unreadOnly } : next;
	}

	function selectView(view: 'unread' | 'all' | 'follow-up') {
		if (view !== 'follow-up') mainFilters = { ...mainFilters, unreadOnly: view === 'unread' };
		if (followUpOnly === (view === 'follow-up')) return;
		const url = new URL(page.url.href);
		if (view === 'follow-up') url.searchParams.set('view', FOLLOW_UP_VIEW);
		else url.searchParams.delete('view');
		url.searchParams.delete('item');
		void goto(url, { replace: true, reset: false });
	}

	function selectPublication(value: string) {
		resetView();
		publicationFilter = value;
		selectedPublication = publications.find((publication) => publication.id === value) ?? null;
	}

	/** Everything people said about one post, answered or not. */
	function showPost(item: EngagementItem) {
		const post = publications.find((publication) => publication.id === item.publication_id);
		selectPublication(item.publication_id ?? '');
		selectedPublication = post ?? null;
		filteredPostTitle = item.publication_title || item.publication_excerpt || '';
	}

	function uniqueByID<T extends { id: string }>(items: T[]): T[] {
		return [...new Map(items.map((item) => [item.id, item])).values()];
	}

	function fitsView(item: EngagementItem) {
		if (hasTimestamp(item.archived_at) !== archived) return false;
		if (followUpOnly) return hasTimestamp(item.follow_up_at);
		return !unreadOnly || !hasTimestamp(item.read_at);
	}

	function loadMoreEngagement() {
		return fetchKeepingScroll(
			() =>
				window.matchMedia(PHONE_LAYOUT).matches
					? window
					: (document.querySelector<HTMLElement>('[data-inbox-list]') ?? undefined),
			'data-inbox-row',
			() => engagementQuery.fetchNextPage()
		);
	}

	function refresh() {
		if (!engagementAllDisabled) return refreshState.run();
	}

	async function dismissLabel(
		item: EngagementItem,
		field: 'spam' | 'labels',
		dismissed = true,
		restoreTriage?: EngagementItem['triage']
	) {
		if (!canEdit || busy.has(item.id)) return;
		const view = captureEngagementMutationView(item.id);
		const previousTriage = item.triage;
		busy.add(item.id);
		try {
			const { error, response } = await client.PUT('/engagement/{item_id}/triage', {
				params: { path: { item_id: item.id } },
				body: { workspace_id: view.workspaceID, field, dismissed }
			});
			if (!settleQueryMutationSession(view.session, response)) return;
			if (error) throw error;
			const nextTriage = dismissed
				? item.triage
					? field === 'spam'
						? { ...item.triage, suspected_spam: false }
						: { ...item.triage, intent: undefined, needs_reply: false }
					: item.triage
				: (restoreTriage ?? item.triage);
			const affected = [{ queryKey: inboxQueryKeys.engagementRoot(view.workspaceID) }];
			const detailKey = inboxQueryKeys.engagementDetail(view.workspaceID, item.id);
			await reconcileQueryMutation(queryClient, view.session, {
				cancel: affected,
				reconcile: () => {
					patchItem(view, item.id, { triage: nextTriage });
					queryClient.setQueryData<components['schemas']['EngagementDetail']>(
						detailKey,
						(current) =>
							current ? { ...current, item: { ...current.item, triage: nextTriage } } : current
					);
				},
				invalidate: [{ ...affected[0], refetchType: 'none' }]
			});
			if (selection.id === item.id && active) {
				selection.hold({ ...active, triage: nextTriage });
			}
			if (dismissed && viewGuard.isCurrent(view))
				undo.offer(
					field === 'spam' ? m.engagement_triage_cleared() : m.engagement_triage_dismissed(),
					() => {
						if (viewGuard.isCurrent(view))
							void dismissLabel({ ...item, triage: nextTriage }, field, false, previousTriage);
					}
				);
		} catch (cause) {
			if (viewGuard.isCurrent(view))
				showToast(toUserMessage(cause, m.engagement_action_failed()), 'error');
		} finally {
			busy.delete(item.id);
		}
	}

	async function markAllMatchingRead() {
		if (!workspaceId || !canEdit || markingAll) return;
		const view = captureEngagementMutationView('');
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
		markingAll = true;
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
				invalidate: [
					{ queryKey: inboxQueryKeys.engagementRoot(view.workspaceID) },
					{ queryKey: inboxQueryKeys.summary(view.workspaceID) }
				]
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
			markingAll = false;
		}
	}

	/** Requests for one item run in order, so an undo never overtakes what it undoes. */
	const requests = new Map<string, Promise<unknown>>();

	function patchItem(view: EngagementMutationScope, id: string, patch: Partial<EngagementItem>) {
		updateInfinitePages<EngagementPage>(view.queryKey, (page) => ({
			...page,
			items: (page.items ?? []).map((item) => (item.id === id ? { ...item, ...patch } : item))
		}));
	}

	function patchFor(item: EngagementItem, state: StateChange): Partial<EngagementItem> {
		const now = new Date().toISOString();
		const patch: Partial<EngagementItem> = {};
		if (state.read !== undefined) patch.read_at = state.read ? now : undefined;
		if (state.archived !== undefined) patch.archived_at = state.archived ? now : undefined;
		if (state.follow_up !== undefined)
			patch.follow_up_at = state.follow_up ? item.follow_up_at || now : undefined;
		return patch;
	}

	const waits = (item: Partial<EngagementItem>) =>
		!hasTimestamp(item.read_at) && !hasTimestamp(item.archived_at);

	/** Applies at once, then tells the server. A refusal puts the item back as it was. */
	async function setState(item: EngagementItem, state: StateChange): Promise<boolean> {
		if (!workspaceId || !canEdit || engagementAllDisabled) return false;
		const view = captureEngagementMutationView(item.id);
		const before = {
			read_at: item.read_at,
			archived_at: item.archived_at,
			follow_up_at: item.follow_up_at
		};
		const patch = patchFor(item, state);
		const counted = Number(waits({ ...before, ...patch })) - Number(waits(before));
		touched.add(item.id);
		saving.set(item.id, { ...saving.get(item.id), ...patch });
		patchItem(view, item.id, patch);
		selection.hold({ ...item, ...patch });
		adjustUnread(view.workspaceID, 'unread_comments', counted);
		const affected = { queryKey: inboxQueryKeys.engagementRoot(view.workspaceID) };
		const previous = requests.get(item.id);
		const request = (async () => {
			await previous;
			await queryClient.cancelQueries(affected);
			const result = await client
				.POST('/engagement/state', {
					body: { workspace_id: view.workspaceID, ids: [item.id], ...state }
				})
				.catch(() => undefined);
			if (result && !settleQueryMutationSession(view.session, result.response)) return false;
			if (!result || result.error) {
				if (!viewGuard.isCurrent(view)) return false;
				patchItem(view, item.id, before);
				if (selection.id === item.id) selection.hold({ ...item, ...before });
				adjustUnread(view.workspaceID, 'unread_comments', -counted);
				showToast(m.engagement_action_failed(), 'error');
				return false;
			}
			if (state.read) void notificationInbox.reconcileInboxRead(view);
			return reconcileQueryMutation(queryClient, view.session, {
				reconcile: () => patchItem(view, item.id, patch),
				invalidate: [
					{ ...affected, refetchType: 'none' },
					{ queryKey: inboxQueryKeys.summary(view.workspaceID) }
				]
			});
		})();
		requests.set(item.id, request);
		const done = await request.catch(() => false);
		if (requests.get(item.id) === request) {
			requests.delete(item.id);
			saving.delete(item.id);
		}
		return done;
	}

	/** Changes an item, moves on when it is finished with, and offers the way back. */
	function change(item: EngagementItem, state: StateChange, message: string) {
		if (!canEdit || engagementAllDisabled) return;
		const reverse: StateChange = {};
		if (state.read !== undefined) reverse.read = hasTimestamp(item.read_at);
		if (state.archived !== undefined) reverse.archived = hasTimestamp(item.archived_at);
		if (state.follow_up !== undefined) reverse.follow_up = hasTimestamp(item.follow_up_at);
		const finished = Boolean(state.read) || state.archived !== undefined;
		const list = items;
		const changed = { ...item, ...patchFor(item, state) };
		void setState(item, state).then((done) => {
			if (!done && finished) cleared -= 1;
		});
		if (finished) cleared += 1;
		if (finished || !fitsView(changed)) advanceFrom(item, list);
		undo.offer(message, () => {
			if (finished) cleared -= 1;
			const returned = setState(changed, reverse).then(async (done) => {
				if (done && !items.some((entry) => entry.id === item.id)) await engagementQuery.refetch();
			});
			const wasOnList = !selection.wide && !selection.id;
			if (!wasOnList) selection.open(item.id, { ...changed, ...patchFor(changed, reverse) });
			void focusReturningRow(item.id, returned);
		});
	}

	function finish(item: EngagementItem) {
		change(
			item,
			followUpOnly ? { read: true, follow_up: false } : { read: true },
			m.inbox_done_notice({ name: authorLabel(item) })
		);
	}

	function reopen(item: EngagementItem) {
		change(item, { read: false }, m.engagement_unread_success());
	}

	function toggleFollowUp(item: EngagementItem) {
		const flagged = hasTimestamp(item.follow_up_at);
		change(
			item,
			{ follow_up: !flagged },
			flagged ? m.engagement_follow_up_cleared() : m.engagement_follow_up_flagged()
		);
	}

	function toggleArchived(item: EngagementItem) {
		change(
			item,
			{ archived: !archived },
			archived ? m.engagement_restored_success() : m.engagement_archived_success()
		);
	}

	/** The next conversation that still waits, from the list as it was before the change. */
	function advanceFrom(item: EngagementItem, list: EngagementItem[]) {
		if (selection.id !== item.id) return;
		const mixed = !unreadOnly && !followUpOnly && !archived;
		const next = neighbour(list, item.id, (entry) => !mixed || !hasTimestamp(entry.read_at));
		const keepFocus = focusIsInInbox();
		if (next) selection.open(next.id, next);
		else if (!mixed) selection.close();
		if (selection.wide && next && keepFocus) void tick().then(() => focusRow(next.id));
		else if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
	}

	async function queueAction(
		item: EngagementItem,
		action: ProviderAction,
		announce = true,
		retried?: UnresolvedReply
	) {
		if (!workspaceId || engagementAllDisabled || busy.has(item.id)) return false;
		if (item.kind === 'review' && item.reply_operation_state === 'active') return false;
		const identity = auth.captureIdentity();
		if (!identity) return false;
		const scope = captureEngagementMutationView(item.id);
		const submittedReply = action === 'reply' ? (retried?.body ?? draftFor(item)) : '';
		busy.add(item.id);
		if (action === 'reply') sendErrors.delete(item.id);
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
					// One retry per unsent reply, however many tabs or clicks ask for it.
					client_operation_id: retried ? `retry:${retried.job_id}` : operation.id,
					message: action === 'reply' ? submittedReply.trim() : undefined
				}
			});
			if (!settleQueryMutationSession(scope.session, response)) return false;
			if (apiError) {
				if (announce && viewGuard.isCurrent(scope)) {
					const reason = toUserMessage(
						{ ...apiError, status: response.status },
						m.engagement_action_failed_on({ platform: getPlatformName(item.platform) })
					);
					if (action === 'reply') sendErrors.set(item.id, reason);
					else showToast(reason, 'error');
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
			if (action === 'reply') {
				if (item.kind !== 'review') answered.set(item.id, item);
				if (item.kind !== 'review')
					sentReplies.set(item.id, {
						text: submittedReply.trim(),
						jobId: data?.job_id,
						platform: item.platform,
						state: 'sending'
					});
				if (drafts.get(item.id) === submittedReply || !drafts.has(item.id)) drafts.delete(item.id);
				recovered.delete(item.id);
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
				if (selection.id === item.id && active)
					selection.hold({ ...active, liked, can_like: !liked, can_unlike: liked });
			}
			if (!viewGuard.isCurrent(scope)) return false;
			const current = items.find((entry) => entry.id === item.id) ?? item;
			if (action === 'reply') {
				if (!hasTimestamp(current.read_at)) cleared += 1;
				const list = items;
				void setState(current, { read: true });
				advanceFrom(item, list);
			} else if (!hasTimestamp(current.read_at) && action !== 'like' && action !== 'unlike') {
				void setState(current, { read: true });
			}
			return true;
		} catch {
			if (announce && viewGuard.isCurrent(scope)) {
				if (action === 'reply') sendErrors.set(item.id, m.inbox_reply_not_sent());
				else showToast(m.engagement_action_failed(), 'error');
			}
			return false;
		} finally {
			busy.delete(item.id);
		}
	}

	/**
	 * The network answers later. A refusal brings the conversation back with its words
	 * in the field. A reply it never confirmed may be public, so that one stays in the
	 * thread and nothing here is ready to send it twice.
	 */
	async function settleReply(id: string, sent: boolean) {
		const reply = sentReplies.get(id);
		if (!reply) return;
		if (sent) {
			sentReplies.set(id, { ...reply, state: 'sent' });
			void queryClient.invalidateQueries({
				queryKey: inboxQueryKeys.engagementDetail(workspaceId, id),
				exact: true
			});
			void queryClient.invalidateQueries({
				queryKey: inboxQueryKeys.engagementRoot(workspaceId),
				refetchType: 'none'
			});
			return;
		}
		const outcome = await queryClient
			.fetchQuery({ ...engagementDetailQueryOptions(inboxQueryAPI, workspaceId, id), staleTime: 0 })
			.then((fresh) => fresh.unresolved_reply)
			.catch(() => undefined);
		if (sentReplies.get(id)?.jobId !== reply.jobId) return;
		sentReplies.delete(id);
		const known = outcome?.job_id === reply.jobId ? outcome : undefined;
		const unconfirmed = known?.state === 'unconfirmed';
		if (!unconfirmed) {
			if (!drafts.get(id)?.trim()) {
				drafts.set(id, reply.text);
				if (reply.jobId) recovered.set(id, reply.jobId);
			}
			sendErrors.set(
				id,
				known && reply.platform
					? unresolvedReplyReason(known, reply.platform)
					: m.inbox_reply_not_sent()
			);
		}
		const item = items.find((entry) => entry.id === id) ?? answered.get(id);
		if (!item) return;
		cleared = Math.max(0, cleared - 1);
		void setState({ ...item, read_at: item.read_at || new Date().toISOString() }, { read: false });
		if (selection.id === id) return;
		const notice = unconfirmed
			? m.inbox_reply_to_not_confirmed({ name: authorLabel(item) })
			: m.inbox_reply_to_not_sent({ name: authorLabel(item) });
		notify(notice, 'error', {
			position: 'top-center',
			actionLabel: m.inbox_open_conversation(),
			onAction: () => selection.open(id, { ...item, read_at: undefined })
		});
	}

	/** A specific toast for actions whose result is not already visible on the row. */
	function actionQueuedMessage(action: ProviderAction, platformKey: string): string {
		const platform = getPlatformName(platformKey);
		switch (action) {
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

	function captureEngagementMutationView(itemID: string): EngagementMutationScope {
		return {
			...viewGuard.capture(),
			itemID,
			queryKey: inboxQueryKeys.engagement(workspaceId, engagementFilters)
		};
	}

	function retryReads() {
		if (engagementQuery.isError) void engagementQuery.refetch();
		if (accountsQuery.isError) void accountsQuery.refetch();
		if (featuresQuery.isError) void featuresQuery.refetch();
	}

	function showToast(message: string, tone: 'success' | 'error') {
		notify(message, tone, { position: 'top-center' });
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
				onAction: () => void goto(resolveAppPath(`/ideas#scratch-${note.id}`))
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
		confirmScope = captureEngagementMutationView(item.id);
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

	function draftFor(item: EngagementItem) {
		return drafts.get(item.id) ?? item.subject?.review?.owner_reply?.text ?? '';
	}

	function writeDraft(id: string, value: string) {
		drafts.set(id, value);
		// An emptied field gives the unsent words back to the thread.
		if (!value.trim()) recovered.delete(id);
	}

	/** Puts an unsent reply back in the field, after anything already written there. */
	async function editUnresolved(item: EngagementItem, reply: UnresolvedReply) {
		const draft = drafts.get(item.id)?.trimEnd();
		drafts.set(item.id, draft ? `${draft}\n\n${reply.body}` : reply.body);
		recovered.set(item.id, reply.job_id);
		await tick();
		focusReply();
	}

	function openItem(id: string, keyboard: boolean) {
		selection.open(id);
		if (!keyboard) return;
		// Enter goes into the conversation; Escape comes back to the row.
		void tick().then(() =>
			document
				.querySelector<HTMLElement>('[data-inbox-reply], [data-inbox-conversation] button')
				?.focus()
		);
	}

	function leaveConversation(id: string) {
		if (!selection.wide) selection.close();
		void tick().then(() => focusRow(id));
	}

	function handleTriageKey(event: KeyboardEvent) {
		const target = event.target;
		const command = triageCommand(
			event,
			(selector) => target instanceof Element && Boolean(target.closest(selector))
		);
		if (!command || confirmDialogOpen || shortcutsOpen) return;
		if (command === 'help' || command === 'undo') {
			event.preventDefault();
			if (command === 'help') shortcutsOpen = true;
			else undo.run();
			return;
		}
		if (command === 'next' || command === 'previous') {
			event.preventDefault();
			// Beside the list a move opens the conversation; over it, only focus moves.
			const current = selection.wide || selection.id ? selection.id : focusedRow();
			const index = items.findIndex((item) => item.id === current);
			const step = command === 'next' ? 1 : -1;
			const next = items[index < 0 ? 0 : Math.min(items.length - 1, Math.max(0, index + step))];
			if (!next) return;
			if (selection.wide || selection.id) selection.open(next.id, next);
			void tick().then(() => focusRow(next.id));
			return;
		}
		const item = selection.id ? active : items.find((entry) => entry.id === focusedRow());
		if (!item) return;
		if (command === 'back') {
			if (!selection.id) return;
			event.preventDefault();
			leaveConversation(item.id);
			return;
		}
		event.preventDefault();
		if (command === 'history') people.toggle();
		else if (command === 'reply') {
			selection.open(item.id, item);
			void tick().then(focusReply);
		} else if (command === 'follow-up') toggleFollowUp(item);
		else if (command === 'done') {
			if (!hasTimestamp(item.read_at) || followUpOnly) finish(item);
			else advanceFrom(item, items);
		}
	}

	function focusedRow() {
		return (
			document.activeElement?.closest('[data-inbox-row]')?.getAttribute('data-inbox-row') ?? ''
		);
	}

	function replyLimit(item: EngagementItem) {
		if (item.kind === 'review') return undefined;
		return replyCharacterLimit(
			getPlatformKey(item.platform),
			accountFor(item)?.limit_profile,
			PLATFORM_LIMITS
		);
	}

	function measureReply(item: EngagementItem, draft: string) {
		const text = draft.trim();
		if (item.kind === 'review') {
			const bytes = countUTF8Bytes(text);
			return { count: m.engagement_review_reply_bytes({ count: bytes }), over: bytes > 4096 };
		}
		const limit = replyLimit(item);
		if (limit === undefined) return { count: undefined, over: false };
		const length = countPlatformText(getPlatformKey(item.platform), text);
		return { count: `${length}/${limit}`, over: length > limit };
	}

	function replyReconnect(item: EngagementItem) {
		const account = accountFor(item);
		return account && canEdit && !hasTimestamp(item.deleted_at)
			? accountToReconnect([account], featuresOf(account.id), 'engagement')
			: undefined;
	}

	function featuresOf(accountId: string) {
		return engagementFeatures.filter((feature) => feature.social_account_id === accountId);
	}

	/** Why this one cannot be answered, or nothing when it can. */
	function replyBlocked(item: EngagementItem) {
		if (hasTimestamp(item.deleted_at)) return m.engagement_deleted_item();
		if (!canEdit) return m.inbox_reply_role();
		const reconnect = replyReconnect(item);
		if (reconnect) return reconnectToReply(reconnect);
		if (allFeatureEffectiveDisabled(featuresOf(item.social_account_id), 'engagement'))
			return m.engagement_feature_disabled_notice();
		if (item.reply_operation_state === 'active') return m.engagement_review_reply_busy();
		if (!item.can_reply)
			return m.inbox_reply_unavailable({ platform: getPlatformName(item.platform) });
		return undefined;
	}

	function rowPreview(item: EngagementItem) {
		if (hasTimestamp(item.deleted_at)) return m.engagement_deleted_item();
		if (item.body.trim()) return item.body.trim();
		if (item.kind === 'review') return m.engagement_rating_only();
		return item.attachments?.[0]?.name || m.engagement_open_attachment();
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

	function publicationLabel(publication: Publication) {
		return publication.title || publication.source_text?.slice(0, 80) || m.common_untitled_post();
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

{#snippet navigation()}
	<CommunicationsNavigation active={feed?.id ?? 'all'} />
{/snippet}

{#snippet tools()}
	<InboxToolbar
		searchLabel={m.engagement_search_placeholder()}
		{accounts}
		{platformOptions}
		{filters}
		onchange={changeFilters}
		followUp={{ active: followUpOnly, onchange: selectView }}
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
				class="h-9 w-full text-sm [@media(pointer:coarse)]:h-11"
				onValueChange={selectPublication}
				onOpenChange={(open) => {
					if (open) publicationPickerOpened = true;
				}}
				onSearch={searchPublications}
				onLoadMore={() => void publicationQuery.fetchNextPage()}
				onRetry={() => void publicationQuery.refetch()}
			/>
		</div>
		{#if includesComments && (triageEnabled || triageFilter)}
			<CommentLabelFilter
				value={triageFilter}
				onchange={(filter) => {
					resetView();
					selectedLabel = filter;
				}}
			/>
		{/if}
	</InboxToolbar>
{/snippet}

<PageContainer
	title={m.common_inbox()}
	{navigation}
	tools={nothingHere ? undefined : tools}
	headerActionLayout="inline"
	width="wide"
	contentLayout="fill"
	loading={initialLoading}
	loadingLayout="list"
	loadingItems={6}
>
	{#snippet actions()}
		<InboxActions
			issues={collectionIssues}
			issuesDescription={m.engagement_collection_issues_description()}
			refreshLabel={m.engagement_refresh()}
			refreshTestId="engagement-refresh"
			refreshing={refreshState.busy}
			refreshDisabled={!workspaceId || engagementAllDisabled}
			onrefresh={() => void refresh()}
			onshortcuts={() => (shortcutsOpen = true)}
			onmarkall={matchingTotal > 0 && canEdit ? () => void markAllMatchingRead() : undefined}
			{markingAll}
		/>
	{/snippet}

	<div class="flex min-h-0 flex-1 flex-col gap-3">
		<InboxUpdates {workspaceId} view="comments" viewKey={engagementViewKey()} />
		{#if backgroundError}
			<InboxRetryNotice message={backgroundError} onretry={retryReads} />
		{/if}

		{#if showEngagementDisabledNotice}
			<InboxFeatureDisabled
				testId="engagement"
				reason={engagementReason}
				reconnect={engagementReconnect}
				notice={m.engagement_feature_disabled_notice()}
			/>
		{/if}
		{#if error && !engagementAllDisabled}
			<InboxRetryNotice message={error} onretry={() => void engagementQuery.refetch()} />
		{:else if engagementEmptyIsFeatureDisabled && !active}
			<InboxFeatureDisabled
				testId="engagement"
				reason={engagementReason}
				reconnect={engagementReconnect}
				empty={{ title: m.engagement_feature_disabled_title(), iconRole: 'communications' }}
			/>
		{:else if engagementQuery.data && items.length === 0 && nextCursor && !pageError}
			<PageLoading items={5} />
		{:else if engagementQuery.data && (items.length > 0 || active)}
			<InboxPanes
				wide={selection.wide}
				open={Boolean(selection.id)}
				label={m.common_inbox()}
				conversationLabel={active
					? m.inbox_conversation_with({ name: authorLabel(active) })
					: m.common_loading()}
				busy={loading || loadingMore}
				aside={people.aside ? personAside : undefined}
			>
				{#snippet list()}
					<ul class="md:space-y-0.5 max-md:divide-y">
						{#each items as item (item.id)}
							<InboxRow
								id={item.id}
								name={authorLabel(item)}
								platform={item.platform}
								avatarUrl={item.author_avatar_url}
								preview={rowPreview(item)}
								stars={item.subject?.review?.stars}
								time={item.remote_created_at || item.created_at}
								now={clock.ms}
								unread={!hasTimestamp(item.read_at)}
								mixed={!unreadOnly}
								followUp={hasTimestamp(item.follow_up_at)}
								replied={hasTimestamp(item.replied_at) || sentReplies.has(item.id)}
								notSent={sendErrors.has(item.id)}
								selected={selection.wide && selection.id === item.id}
								onopen={(keyboard) => openItem(item.id, keyboard)}
								ondone={canEdit && !engagementAllDisabled && !hasTimestamp(item.read_at)
									? () => finish(item)
									: undefined}
								onfollowup={canEdit && !engagementAllDisabled
									? () => toggleFollowUp(item)
									: undefined}
							/>
						{/each}
					</ul>
					{#if pageError}
						<InboxRetryNotice message={pageError} onretry={() => void loadMoreEngagement()} />
					{:else if nextCursor}
						<div class="flex justify-center py-3">
							<Button
								variant="outline"
								disabled={loadingMore}
								onclick={() => void loadMoreEngagement()}
							>
								{loadingMore ? m.common_loading() : m.engagement_load_older()}
							</Button>
						</div>
					{/if}
				{/snippet}
				{#snippet notice()}
					<UndoNotice message={undo.message} onundo={undo.run} />
				{/snippet}
				{#snippet conversation()}
					{#if active}
						{#key active.id}{@render openConversation(active)}{/key}
					{:else if detailQuery.isError}
						<div class="p-4">
							<InboxRetryNotice
								message={toUserMessage(detailQuery.error, m.engagement_load_failed())}
								onretry={() => void detailQuery.refetch()}
							/>
						</div>
					{/if}
				{/snippet}
			</InboxPanes>
		{:else if engagementQuery.data}
			{#if accounts.length === 0}
				<EmptyState
					themeIconRole="communications"
					title={m.engagement_empty_title()}
					description={m.engagement_empty_body()}
					actionLabel={m.common_connect_an_account()}
					actionHref="/settings?tab=accounts"
					size="lg"
				>
					{#snippet picture()}<EmptyPicture of="inbox" />{/snippet}
				</EmptyState>
			{:else if searchQuery}
				<EmptyState
					themeIconRole="communications"
					title={m.engagement_search_empty_title({ query: searchQuery })}
					actionLabel={m.posts_clear_search()}
					onAction={() => changeFilters({ ...filters, search: '' })}
					size="lg"
				/>
			{:else if triageFilter}
				<EmptyState
					themeIconRole="tag"
					title={m.engagement_triage_empty()}
					actionLabel={m.engagement_triage_clear()}
					onAction={() => (selectedLabel = undefined)}
					size="lg"
				/>
			{:else if followUpOnly}
				<EmptyState
					themeIconRole="time"
					title={m.engagement_follow_up_empty_title()}
					description={m.engagement_follow_up_empty_description()}
					actionLabel={m.engagement_follow_up_show_all()}
					onAction={() => selectView('all')}
					size="lg"
				/>
			{:else if unreadOnly && !neverHadItems}
				<EmptyState
					themeIconRole="check"
					title={m.common_you_re_all_caught_up()}
					description={cleared === 1
						? m.inbox_cleared_one()
						: cleared > 1
							? m.inbox_cleared({ count: cleared })
							: undefined}
					actionLabel={m.engagement_empty_show_all()}
					onAction={() => changeFilters({ ...filters, unreadOnly: false })}
					size="lg"
				/>
			{:else}
				<EmptyState
					themeIconRole="communications"
					title={emptyTitle}
					description={emptyDescription}
					size="lg"
				/>
			{/if}
		{/if}
	</div>
</PageContainer>

{#if items.length === 0 && !active}
	<div
		class="fixed inset-x-3 bottom-[calc(var(--mobile-bottom-nav-clearance,0px)+0.75rem)] z-30 mx-auto max-w-sm"
	>
		<UndoNotice message={undo.message} onundo={undo.run} />
	</div>
{/if}

{#each sentReplies as [id, sent] (id)}
	{#if sent.jobId && sent.state === 'sending'}
		<ReplyWatch {workspaceId} jobId={sent.jobId} onsettled={(done) => void settleReply(id, done)} />
	{/if}
{/each}

{#snippet openConversation(item: EngagementItem)}
	<EngagementConversation
		{item}
		{detail}
		author={authorLabel}
		account={replyingAs(item)}
		now={clock.ms}
		archived={hasTimestamp(item.archived_at)}
		{canEdit}
		isAdmin={workspaceCtx.currentWorkspace?.role === 'admin'}
		paused={engagementAllDisabled}
		busy={busy.has(item.id)}
		postLinked={!replyBlocked(item)}
		savingReference={savingReferenceID === item.id}
		sent={sentReplies.get(item.id)}
		unresolved={unresolvedInField ? undefined : unresolved}
		issue={collectionIssues.find((issue) => issue.accountId === item.social_account_id)}
		onback={selection.wide ? undefined : () => leaveConversation(item.id)}
		ondone={() => finish(item)}
		onreopen={() => reopen(item)}
		onfollowup={() => toggleFollowUp(item)}
		onarchive={() => toggleArchived(item)}
		onlike={() => void queueAction(item, item.liked ? 'unlike' : 'like')}
		onfilterpost={item.publication_id && publicationFilter !== item.publication_id
			? () => showPost(item)
			: undefined}
		onclearspam={() => void dismissLabel(item, 'spam')}
		ondismisslabels={() => void dismissLabel(item, 'labels')}
		onsavereference={() => void saveCommentReference(item)}
		onprovider={(action) => requestProviderAction(item, action)}
		onretry={unresolved && !replyBlocked(item)
			? () => void queueAction(item, 'reply', true, unresolved)
			: undefined}
		onedit={unresolved && !replyBlocked(item)
			? () => void editUnresolved(item, unresolved)
			: undefined}
		{noteLabel}
		onnote={() => people.person && notes.begin(people.person)}
		person={personStrip}
	>
		{#snippet reply()}
			{@const measured = measureReply(item, draftFor(item))}
			<ReplyBar
				bind:value={() => draftFor(item), (value) => writeDraft(item.id, value)}
				placeholder={m.engagement_reply_placeholder()}
				sendLabel={m.engagement_send_reply()}
				replyingAs={replyingAs(item)}
				count={measured.count}
				over={measured.over}
				canSend={Boolean(draftFor(item).trim()) &&
					!measured.over &&
					draftFor(item) !== item.subject?.review?.owner_reply?.text}
				sending={busy.has(item.id)}
				error={sendErrors.get(item.id) ??
					(unresolved && unresolvedInField
						? unresolvedReplyReason(unresolved, item.platform)
						: undefined)}
				blocked={replyBlocked(item)}
				onsend={() => void queueAction(item, 'reply')}
				onescape={() => leaveConversation(item.id)}
			>
				{#snippet blockedAction()}
					{@const reconnect = replyReconnect(item)}
					{#if reconnect}
						<Button
							href="/settings?tab=accounts&account_id={encodeURIComponent(reconnect.id)}"
							variant="outline"
							size="sm">{m.common_reconnect_account()}</Button
						>
					{/if}
					{#if item.provider_post_url && !hasTimestamp(item.deleted_at)}
						<Button
							href={item.provider_post_url}
							target="_blank"
							rel="noreferrer"
							variant="outline"
							size="sm"
						>
							<ThemeIcon role="external-link" class="size-4" />
							{m.engagement_open_provider({ platform: getPlatformName(item.platform) })}
						</Button>
					{/if}
				{/snippet}
				{#snippet notice()}
					{#if !selection.wide}
						<div class="absolute inset-x-3 bottom-full mx-auto mb-3 max-w-sm">
							<UndoNotice message={undo.message} onundo={undo.run} />
						</div>
					{/if}
				{/snippet}
			</ReplyBar>
		{/snippet}
	</EngagementConversation>
{/snippet}

{#snippet personStrip()}
	<PersonStrip
		person={people.person}
		pending={people.pending}
		{notes}
		{canEdit}
		now={clock.ms}
		shown={people.shown}
		onhistory={people.toggle}
	/>
{/snippet}

{#snippet personAside()}
	{#if people.aside}
		<PersonAside
			{workspaceId}
			person={people.aside}
			current={people.current}
			leaving={people.leaving}
			now={clock.ms}
			onopen={people.openMoment}
			onclose={people.close}
		/>
	{/if}
{/snippet}

<PersonDrawer
	{workspaceId}
	person={people.drawer}
	current={people.current}
	now={clock.ms}
	onopen={people.openMoment}
	onclose={people.close}
/>

<InboxShortcuts bind:open={shortcutsOpen} followUp />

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
