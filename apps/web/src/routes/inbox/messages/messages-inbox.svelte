<script lang="ts">
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import {
		conversationsQueryOptions,
		inboxQueryKeys,
		isReplyWindowClosed,
		messagesQueryOptions,
		type ConversationPage,
		type MessagePage
	} from '@openpost/query-catalog';
	import { createInfiniteQuery, type InfiniteData } from '@tanstack/svelte-query';
	import { tick } from 'svelte';
	import type { Attachment as SvelteAttachment } from 'svelte/attachments';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page as appPage } from '$app/state';
	import { inboxSendOperation } from '#lib/inbox-send-operation.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { client } from '#lib/api/client.ts';
	import type { components } from '#lib/api/types.js';
	import { queryClient } from '#lib/query/client.ts';
	import { settleQueryMutationSession } from '#lib/query/authorization-boundary.ts';
	import { reconcileQueryMutation } from '#lib/query/mutation-reconciliation.ts';
	import { InboxMessageQueryError, inboxQueryAPI } from '#lib/query/inbox.ts';
	import { mergeInboxMessages } from '#lib/query/inbox-message-cache.ts';
	import { notificationInbox } from '#lib/stores/notifications.svelte.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import { triageCommand } from '#lib/inbox-triage.ts';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import CommunicationsNavigation from '../communications-navigation.svelte';
	import ConversationHeader from '../conversation-header.svelte';
	import InboxActions from '../inbox-actions.svelte';
	import InboxPanes from '../inbox-panes.svelte';
	import InboxRow from '../inbox-row.svelte';
	import { KeptMap, keptText } from '../kept-map.svelte.ts';
	import InboxShortcuts from '../inbox-shortcuts.svelte';
	import InboxToolbar from '../inbox-toolbar.svelte';
	import ReplyBar from '../reply-bar.svelte';
	import ThreadBubble from '../thread-bubble.svelte';
	import UndoNotice from '../undo-notice.svelte';
	import InboxUpdates from '#lib/components/inbox-updates.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import EmptyPicture from '#lib/components/empty-picture.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import type { CollectionIssue } from '#lib/components/inbox-collection-issues.svelte';
	import { showToast as notify } from '#lib/toast.ts';
	import { Button } from '@openpost/ui/components/button';
	import {
		accountToReconnect,
		allFeatureEffectiveDisabled,
		collectiveDisabledReason
	} from '#lib/feature-disabled.ts';
	import {
		adjustUnread,
		captureScrollAnchor,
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
		neighbour,
		initialInboxFilters,
		type InboxFilters,
		inboxViewGuard,
		knownPlatforms,
		relativeClock,
		restoreScrollAnchor,
		updateInfinitePages,
		type InboxView,
		type ScrollAnchor
	} from '../inbox-shared.svelte.ts';
	import { inboxPerson } from '../people/inbox-person.svelte.ts';
	import { remembersPeople } from '../people/person-text.ts';
	import PersonAside from '../people/person-aside.svelte';
	import PersonDrawer from '../people/person-drawer.svelte';
	import { personNotes } from '../people/person-notes.svelte.ts';
	import PersonStrip from '../people/person-strip.svelte';
	import InboxFeatureDisabled from '../inbox-feature-disabled.svelte';
	import InboxRetryNotice from '../inbox-retry-notice.svelte';

	type Conversation = components['schemas']['Conversation'];
	type DirectMessage = components['schemas']['DirectMessage'];
	type Attachment = { type: string; url: string; name?: string; thumbnail?: string };
	type AttachmentJSONValue =
		| string
		| number
		| boolean
		| null
		| AttachmentJSONValue[]
		| { [key: string]: AttachmentJSONValue };

	function attachmentFields(
		value: AttachmentJSONValue
	): { [key: string]: AttachmentJSONValue } | null {
		if (value === null || Array.isArray(value) || Object(value) !== value) return null;
		// SAFETY: The recursive JSON union and checks above establish a non-array object.
		return value as { [key: string]: AttachmentJSONValue };
	}

	// The page remounts this view for each Workspace, so its state starts clean.
	const loadedWorkspace = workspaceCtx.currentWorkspace?.id ?? '';
	// The follow-up view lives in the address, so it survives a reload, like in Public.
	const FOLLOW_UP_VIEW = 'follow-up';
	const followUpOnly = $derived(appPage.url.searchParams.get('view') === FOLLOW_UP_VIEW);
	let appliedMessageScope = '';
	let appliedMessageData: InfiniteData<MessagePage> | undefined;
	let messageViewport = $state<HTMLElement>();
	let atLatestMessage = $state(true);
	let hasNewMessages = $state(false);
	let appliedLatestMessageId = '';
	let updateAnchor: ScrollAnchor | null = null;
	/** Per conversation, so a slow send never holds up the next one. */
	const sending = new SvelteSet<string>();
	const drafts = new KeptMap(loadedWorkspace, 'messages:drafts', keptText, (text) =>
		Boolean(text.trim())
	);
	const sendErrors = new KeptMap(loadedWorkspace, 'messages:not-sent', keptText);
	/** What was just sent, shown in the thread until the server answers. */
	const outgoing = new SvelteMap<string, { body: string; at: string }>();
	const uncertain = new SvelteSet<string>();
	/** Conversations finished here. They leave the list once they no longer fit the view. */
	const touched = new SvelteSet<string>();
	/** Changes on their way to the server. They win over a list that was read before they landed. */
	const saving = new SvelteMap<string, Partial<Conversation>>();
	let cleared = $state(0);
	let shortcutsOpen = $state(false);
	let mainFilters = $state.raw(initialInboxFilters);
	// Follow-ups include what was read already.
	const filters = $derived(followUpOnly ? { ...mainFilters, unreadOnly: false } : mainFilters);
	const {
		platform: platformFilter,
		accountId: accountFilter,
		archived,
		unreadOnly,
		search
	} = $derived(filters);
	let retryingMessageId = $state('');
	let collectingHistory = $state(false);
	const clock = relativeClock();

	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const canEdit = $derived(Boolean(workspaceCtx.currentWorkspace?.can_edit));
	const conversationFilters = $derived({
		...(loadedWorkspace === workspaceId ? filters : { ...initialInboxFilters, unreadOnly: false }),
		followUpOnly,
		limit: 100
	});
	const conversationsQuery = createInfiniteQuery(() =>
		conversationsQueryOptions(inboxQueryAPI, workspaceId, conversationFilters)
	);
	const inboxAccountState = inboxAccounts(() => workspaceId);
	const { accountsQuery, featuresQuery } = inboxAccountState;
	const accounts = $derived(inboxAccountState.accounts);
	const messagingFeatures = $derived(inboxAccountState.features);
	const viewGuard = inboxViewGuard(() => workspaceId, conversationViewKey);
	const refreshState = inboxRefresh('messages', viewGuard, showToast);
	const conversations = $derived(
		combineConversations(conversationsQuery.data?.pages ?? [])
			.map((item) => (saving.has(item.id) ? { ...item, ...saving.get(item.id) } : item))
			.filter((conversation) => !touched.has(conversation.id) || fitsView(conversation))
	);
	const selection = inboxSelection('conversation', () => conversations);
	const selectedId = $derived(selection.id);
	const querySelectedID = $derived(loadedWorkspace === workspaceId ? selectedId : '');
	const undo = inboxUndo();
	const messageQuery = createInfiniteQuery(() =>
		messagesQueryOptions(inboxQueryAPI, workspaceId, querySelectedID, { limit: 200 })
	);
	const messages = $derived(combineMessagePages(messageQuery.data?.pages ?? []));
	const syncStates = $derived(conversationsQuery.data?.pages[0]?.sync_states ?? []);
	const platformOptions = $derived(knownPlatforms(conversations, accounts));
	const nextCursor = $derived(conversationsQuery.data?.pages.at(-1)?.next_cursor ?? '');
	const loadingMore = $derived(conversationsQuery.isFetchingNextPage);
	const loading = $derived(
		(conversationsQuery.isFetching && !conversationsQuery.isFetchingNextPage) ||
			accountsQuery.isFetching
	);
	const error = $derived(
		conversationsQuery.isError && !conversationsQuery.data
			? toUserMessage(conversationsQuery.error, m.messages_load_failed())
			: ''
	);
	const backgroundError = $derived.by(() => {
		if (
			conversationsQuery.isError &&
			conversationsQuery.data &&
			!conversationsQuery.isFetchNextPageError
		) {
			return toUserMessage(conversationsQuery.error, m.messages_load_failed());
		}
		if (accountsQuery.isError) return toUserMessage(accountsQuery.error, m.messages_load_failed());
		if (featuresQuery.isError) return toUserMessage(featuresQuery.error, m.messages_load_failed());
		return '';
	});
	const pageError = $derived(
		conversationsQuery.isFetchNextPageError
			? toUserMessage(conversationsQuery.error, m.messages_page_failed())
			: ''
	);
	const loadingMessages = $derived(
		Boolean(querySelectedID) && messageQuery.isPending && !messageQuery.data
	);
	const loadingOlderMessages = $derived(messageQuery.isFetchingNextPage);
	const messageError = $derived(
		messageQuery.isError && !messageQuery.data ? messageQueryError(messageQuery.error) : ''
	);
	const messageBackgroundError = $derived(
		messageQuery.isError && messageQuery.data && !messageQuery.isFetchNextPageError
			? messageQueryError(messageQuery.error)
			: ''
	);
	const messageErrorReference = $derived(
		messageQuery.error instanceof InboxMessageQueryError ? messageQuery.error.requestId : ''
	);
	const olderMessageError = $derived(
		messageQuery.isFetchNextPageError
			? toUserMessage(messageQuery.error, m.messages_older_page_failed())
			: ''
	);
	const messageNextCursor = $derived(messageQuery.data?.pages.at(-1)?.next_cursor ?? '');
	const messagePage = $derived(messageQuery.data?.pages[0]);
	const selected = $derived(
		selection.item ??
			(messagePage?.conversation?.id === querySelectedID ? messagePage?.conversation : undefined)
	);
	const people = inboxPerson({
		workspaceId: () => workspaceId,
		source: () =>
			selected?.counterpart_remote_id && remembersPeople(selected.platform)
				? { conversationId: selected.id }
				: undefined,
		open: (moment) => {
			if (!moment.conversation_id) return false;
			selection.open(moment.conversation_id);
			return true;
		}
	});
	const notes = personNotes(loadedWorkspace);
	const noteLabel = $derived(
		canEdit && people.person
			? people.person.note
				? m.scratchpad_edit()
				: m.people_note_add()
			: undefined
	);
	const replyWindowEnds = $derived(
		messagePage?.conversation?.messaging_window_expires_at ?? selected?.messaging_window_expires_at
	);
	const replyWindowClosed = $derived(
		isReplyWindowClosed(messagePage?.reply_window_required, replyWindowEnds, clock.ms)
	);
	const collectionIssues = $derived<CollectionIssue[]>(
		syncStates
			.filter((state) => state.status === 'permission_required' || state.status === 'failed')
			.map((state) => {
				const account = inboxAccountState.find(state.social_account_id);
				return {
					key: state.id,
					accountId: state.social_account_id,
					name: account ? accountName(account) : getPlatformName(state.platform),
					platform: state.platform,
					avatarUrl: account?.account_avatar_url,
					title: state.error_message || m.messages_sync_attention(),
					action:
						state.status === 'permission_required'
							? {
									label: m.common_reconnect_account(),
									href: `/settings?tab=accounts&account_id=${encodeURIComponent(state.social_account_id)}`
								}
							: { label: m.messaging_refresh(), onclick: refresh, disabled: refreshState.busy }
				};
			})
	);
	const noAccounts = $derived(Boolean(accountsQuery.data) && accounts.length === 0);
	const initialLoading = $derived(
		Boolean(workspaceId) &&
			((conversationsQuery.isPending && !conversationsQuery.data) ||
				(accountsQuery.isPending && !accountsQuery.data) ||
				(accounts.length > 0 && featuresQuery.isPending && !featuresQuery.data)) &&
			!error
	);
	const messagingAllDisabled = $derived(
		accounts.length > 0 && allFeatureEffectiveDisabled(messagingFeatures, 'messaging')
	);
	const hasConversationFilters = $derived(
		Boolean(platformFilter || accountFilter || archived || unreadOnly || search || followUpOnly)
	);
	const messagingReconnect = $derived.by(() => {
		const account = accountToReconnect(accounts, messagingFeatures, 'messaging');
		return account && { id: account.id, message: reconnectToReply(account) };
	});
	const messagingReason = $derived(
		collectiveDisabledReason(messagingFeatures, 'messaging', {
			includeGeneric: false
		})
	);
	const messagingEmptyIsFeatureDisabled = $derived(
		messagingAllDisabled && conversations.length === 0 && !loading && !error
	);
	const showMessagingDisabledNotice = $derived(messagingAllDisabled && conversations.length > 0);

	// Keep the queue topped up while it is being cleared.
	$effect(() => {
		if (!nextCursor || loadingMore || conversationsQuery.isError) return;
		const index = conversations.findIndex((conversation) => conversation.id === selectedId);
		if (conversations.length === 0 || (index >= 0 && index >= conversations.length - 5))
			void conversationsQuery.fetchNextPage();
	});

	$effect.pre(() => {
		void messageQuery.data;
		updateAnchor = captureScrollAnchor(messageViewport, 'data-message-id');
	});

	$effect(() => {
		const data = messageQuery.data;
		const scope = `${workspaceId}:${selectedId}`;
		if (!data || !selectedId || (data === appliedMessageData && scope === appliedMessageScope))
			return;
		const opening = scope !== appliedMessageScope;
		const latestId = messages.at(-1)?.id ?? '';
		const latestChanged = latestId !== appliedLatestMessageId;
		appliedMessageData = data;
		appliedMessageScope = scope;
		appliedLatestMessageId = latestId;
		if (opening || (latestChanged && atLatestMessage)) {
			void scrollToLatestMessage(scope);
		} else {
			if (latestChanged) hasNewMessages = true;
			const anchor = updateAnchor;
			if (anchor)
				void tick().then(() => {
					if (`${workspaceId}:${selectedId}` === scope)
						restoreScrollAnchor(messageViewport, 'data-message-id', anchor);
				});
		}
	});

	function trackMessageScroll() {
		if (!messageViewport) return;
		atLatestMessage =
			messageViewport.scrollHeight - messageViewport.scrollTop - messageViewport.clientHeight < 48;
		if (atLatestMessage) hasNewMessages = false;
	}

	function combineConversations(pages: ConversationPage[]) {
		const byID = new Map<string, Conversation>();
		for (const page of pages) {
			for (const conversation of page.items ?? []) {
				const existing = byID.get(conversation.id);
				if (!existing || Date.parse(conversation.updated_at) > Date.parse(existing.updated_at)) {
					byID.set(conversation.id, conversation);
				}
			}
		}
		return [...byID.values()].sort((left, right) => {
			const leftTime = new Date(left.last_message_at || left.created_at).getTime();
			const rightTime = new Date(right.last_message_at || right.created_at).getTime();
			return rightTime - leftTime || right.id.localeCompare(left.id);
		});
	}

	function fitsView(conversation: Conversation) {
		if (hasTimestamp(conversation.archived_at) !== archived) return false;
		if (followUpOnly) return hasTimestamp(conversation.follow_up_at);
		return !unreadOnly || conversation.unread_count > 0;
	}

	function changeFilters(next: InboxFilters) {
		mainFilters = followUpOnly ? { ...next, unreadOnly: mainFilters.unreadOnly } : next;
		touched.clear();
		selection.close();
	}

	function selectView(view: 'unread' | 'all' | 'follow-up') {
		if (view !== 'follow-up') mainFilters = { ...mainFilters, unreadOnly: view === 'unread' };
		touched.clear();
		if (followUpOnly === (view === 'follow-up')) return selection.close();
		const url = new URL(appPage.url.href);
		if (view === 'follow-up') url.searchParams.set('view', FOLLOW_UP_VIEW);
		else url.searchParams.delete('view');
		url.searchParams.delete('conversation');
		void goto(url, { replace: true, reset: false }).then(() => selection.reset());
	}

	async function loadOlderMessages() {
		if (!selectedId || !messageNextCursor || loadingOlderMessages) return;
		await fetchKeepingScroll(
			() => messageViewport,
			'data-message-id',
			() => messageQuery.fetchNextPage()
		);
	}

	async function scrollToLatestMessage(scope: string) {
		await tick();
		if (`${workspaceId}:${selectedId}` !== scope) return;
		messageViewport?.scrollTo({ top: messageViewport.scrollHeight });
		atLatestMessage = true;
		hasNewMessages = false;
	}

	function combineMessagePages(pages: MessagePage[]) {
		return pages.reduce<DirectMessage[]>(
			(current, page, index) =>
				index === 0 ? (page.items ?? []) : mergeInboxMessages(page.items ?? [], current),
			[]
		);
	}

	const observeOlderMessages: SvelteAttachment<HTMLElement> = (element) => {
		if (!('IntersectionObserver' in window)) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) loadOlderMessages();
			},
			{ root: messageViewport, rootMargin: '120px 0px 0px' }
		);
		observer.observe(element);
		return () => observer.disconnect();
	};

	type StateChange = { read?: boolean; archived?: boolean; follow_up?: boolean };
	/** Requests for one conversation run in order, so an undo never overtakes what it undoes. */
	const requests = new Map<string, Promise<unknown>>();

	function patchFor(conversation: Conversation, state: StateChange): Partial<Conversation> {
		const patch: Partial<Conversation> = {};
		if (state.read !== undefined)
			patch.unread_count = state.read ? 0 : Math.max(1, conversation.unread_count);
		if (state.archived !== undefined)
			patch.archived_at = state.archived ? new Date().toISOString() : undefined;
		if (state.follow_up !== undefined)
			patch.follow_up_at = state.follow_up
				? conversation.follow_up_at || new Date().toISOString()
				: undefined;
		return patch;
	}

	const waits = (conversation: Pick<Conversation, 'unread_count' | 'archived_at'>) =>
		conversation.unread_count > 0 && !hasTimestamp(conversation.archived_at);

	/** Applies at once, then tells the server. A refusal puts the conversation back as it was. */
	async function setState(conversation: Conversation, state: StateChange): Promise<boolean> {
		if (!workspaceId || !canEdit) return false;
		const view = captureConversationMutationView(conversation.id);
		const before = {
			unread_count: conversation.unread_count,
			archived_at: conversation.archived_at,
			follow_up_at: conversation.follow_up_at
		};
		const patch = patchFor(conversation, state);
		const counted = Number(waits({ ...before, ...patch })) - Number(waits(before));
		const patchList = (values: Partial<Conversation>) =>
			updateConversations(view.queryKey, (items) =>
				items.map((item) => (item.id === conversation.id ? { ...item, ...values } : item))
			);
		const apply = (values: Partial<Conversation>) => {
			patchList(values);
			if (selection.id === conversation.id) selection.hold({ ...conversation, ...values });
		};
		saving.set(conversation.id, { ...saving.get(conversation.id), ...patch });
		apply(patch);
		adjustUnread(view.workspaceID, 'unread_conversations', counted);
		const affected = { queryKey: inboxQueryKeys.conversationsRoot(view.workspaceID) };
		const previous = requests.get(conversation.id);
		const request = (async () => {
			await previous;
			await queryClient.cancelQueries(affected);
			const result = await client
				.POST('/messages/{conversation_id}/state', {
					params: { path: { conversation_id: conversation.id } },
					body: { workspace_id: view.workspaceID, ...state }
				})
				.catch(() => undefined);
			if (result && !settleQueryMutationSession(view.session, result.response)) return false;
			if (!result || result.error) {
				if (!viewGuard.isCurrent(view)) return false;
				apply(before);
				adjustUnread(view.workspaceID, 'unread_conversations', -counted);
				showToast(m.engagement_action_failed(), 'error');
				return false;
			}
			if (state.read) void notificationInbox.reconcileInboxRead(view);
			return reconcileQueryMutation(queryClient, view.session, {
				reconcile: () => patchList(patch),
				invalidate: [
					{ ...affected, refetchType: 'none' },
					{ queryKey: inboxQueryKeys.summary(view.workspaceID) }
				]
			});
		})();
		requests.set(conversation.id, request);
		const done = await request.catch(() => false);
		if (requests.get(conversation.id) === request) {
			requests.delete(conversation.id);
			saving.delete(conversation.id);
		}
		return done;
	}

	/** Changes a conversation, moves on when it is finished with, and offers the way back. */
	function change(conversation: Conversation, state: StateChange, message: string) {
		if (!canEdit) return;
		const reverse: StateChange = {};
		if (state.read !== undefined) reverse.read = conversation.unread_count === 0;
		if (state.archived !== undefined) reverse.archived = hasTimestamp(conversation.archived_at);
		if (state.follow_up !== undefined) reverse.follow_up = hasTimestamp(conversation.follow_up_at);
		const finished = Boolean(state.read) || state.archived !== undefined;
		const list = conversations;
		const changed = { ...conversation, ...patchFor(conversation, state) };
		touched.add(conversation.id);
		void setState(conversation, state).then((done) => {
			if (!done && finished) cleared -= 1;
		});
		if (finished) {
			cleared += 1;
			advanceFrom(conversation, list);
		}
		undo.offer(message, () => {
			if (finished) cleared -= 1;
			const returned = setState(changed, reverse).then(async (done) => {
				if (done && !conversations.some((entry) => entry.id === conversation.id))
					await conversationsQuery.refetch();
			});
			if (selection.wide || selection.id)
				selection.open(conversation.id, { ...changed, ...patchFor(changed, reverse) });
			void focusReturningRow(conversation.id, returned);
		});
	}

	function finish(conversation: Conversation) {
		// Answered already: it only has to leave.
		if (!conversation.unread_count && !followUpOnly) {
			touched.add(conversation.id);
			advanceFrom(conversation, conversations);
			return;
		}
		change(
			conversation,
			followUpOnly ? { read: true, follow_up: false } : { read: true },
			m.inbox_done_notice({ name: counterpartLabel(conversation) })
		);
	}

	function toggleFollowUp(conversation: Conversation) {
		const flagged = hasTimestamp(conversation.follow_up_at);
		change(
			conversation,
			{ follow_up: !flagged },
			flagged ? m.engagement_follow_up_cleared() : m.engagement_follow_up_flagged()
		);
	}

	/** The next conversation that still waits, from the list as it was before the change. */
	function advanceFrom(conversation: Conversation, list: Conversation[]) {
		if (selection.id !== conversation.id) return;
		const mixed = !unreadOnly && !archived && !followUpOnly;
		const next = neighbour(list, conversation.id, (entry) => !mixed || entry.unread_count > 0);
		const keepFocus = focusIsInInbox();
		if (next) selection.open(next.id, next);
		else if (!mixed) selection.close();
		if (selection.wide && next && keepFocus) void tick().then(() => focusRow(next.id));
		else if (document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
	}

	function openConversation(id: string, keyboard: boolean) {
		selection.open(id);
		// Enter goes into the conversation; Escape comes back to the row.
		if (keyboard) void tick().then(focusReply);
	}

	function leaveConversation(id: string) {
		if (!selection.wide) selection.close();
		void tick().then(() => focusRow(id));
	}

	function focusedRow() {
		return (
			document.activeElement?.closest('[data-inbox-row]')?.getAttribute('data-inbox-row') ?? ''
		);
	}

	function handleTriageKey(event: KeyboardEvent) {
		const target = event.target;
		const command = triageCommand(
			event,
			(selector) => target instanceof Element && Boolean(target.closest(selector))
		);
		if (!command || shortcutsOpen) return;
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
			const index = conversations.findIndex((entry) => entry.id === current);
			const step = command === 'next' ? 1 : -1;
			const next =
				conversations[
					index < 0 ? 0 : Math.min(conversations.length - 1, Math.max(0, index + step))
				];
			if (!next) return;
			if (selection.wide || selection.id) selection.open(next.id, next);
			void tick().then(() => focusRow(next.id));
			return;
		}
		const conversation = selection.id
			? selected
			: conversations.find((entry) => entry.id === focusedRow());
		if (!conversation) return;
		if (command === 'back') {
			if (!selection.id) return;
			event.preventDefault();
			leaveConversation(conversation.id);
			return;
		}
		event.preventDefault();
		if (command === 'history') people.toggle();
		else if (command === 'reply') {
			selection.open(conversation.id, conversation);
			void tick().then(focusReply);
		} else if (command === 'follow-up') toggleFollowUp(conversation);
		else finish(conversation);
	}

	/** Why this conversation cannot be answered, or nothing when it can. */
	function replyBlocked(conversation: Conversation) {
		if (!canEdit) return m.inbox_reply_role();
		const accountId = conversation.social_account_id;
		const features = messagingFeatures.filter((feature) => feature.social_account_id === accountId);
		if (allFeatureEffectiveDisabled(features, 'messaging')) {
			const account = inboxAccountState.find(accountId);
			const reconnect = account && accountToReconnect([account], features, 'messaging');
			return reconnect ? reconnectToReply(reconnect) : m.messages_feature_disabled_notice();
		}
		return replyWindowClosed ? m.messages_window_closed() : undefined;
	}

	async function sendMessage() {
		const conversation = selected;
		const submittedDraft = drafts.get(selectedId) ?? '';
		if (
			!workspaceId ||
			!conversation ||
			sending.has(conversation.id) ||
			!submittedDraft.trim() ||
			replyBlocked(conversation)
		)
			return;
		const identity = auth.captureIdentity();
		if (!identity) return;
		const view = captureConversationMutationView(conversation.id);
		sending.add(conversation.id);
		sendErrors.delete(conversation.id);
		uncertain.delete(conversation.id);
		const body = submittedDraft.trim();
		// It moves from the field into the thread at once, and comes back if it did not go out.
		outgoing.set(conversation.id, { body, at: new Date().toISOString() });
		drafts.delete(conversation.id);
		let sent = false;
		void scrollToLatestMessage(`${workspaceId}:${conversation.id}`);
		try {
			const operation = await inboxSendOperation(
				identity.userID,
				view.workspaceID,
				view.conversationID,
				body
			);
			if (!viewGuard.isCurrent(view)) return;
			const pendingOlderPage =
				selectedId === view.conversationID && messageQuery.isFetchingNextPage
					? messageQuery.fetchNextPage({ cancelRefetch: false })
					: null;
			const {
				data,
				error: problem,
				response
			} = await client.POST('/messages/{conversation_id}/send', {
				params: { path: { conversation_id: view.conversationID } },
				body: { workspace_id: view.workspaceID, message: body, client_operation_id: operation.id }
			});
			if (!settleQueryMutationSession(view.session, response)) return;
			sent = !problem && Boolean(data);
			if (problem || !data) {
				if (viewGuard.isCurrent(view)) {
					const unsure = response.status >= 500 || response.status === 408;
					if (unsure) uncertain.add(conversation.id);
					sendErrors.set(
						conversation.id,
						unsure
							? m.messages_send_uncertain()
							: toUserMessage({ ...problem, status: response.status }, m.messages_send_failed())
					);
				}
				return;
			}
			operation.complete();
			void notificationInbox.reconcileInboxRead(view);
			const queryKey = inboxQueryKeys.messages(view.workspaceID, view.conversationID, {
				limit: 200
			});
			const listed = await reconcileSentMessage(view, queryKey, data, pendingOlderPage);
			outgoing.delete(conversation.id);
			if (!listed) return;
			await reconcileQueryMutation(queryClient, view.session, {
				invalidate: [
					{ queryKey: inboxQueryKeys.conversationsRoot(view.workspaceID), refetchType: 'none' }
				]
			});
			if (!viewGuard.isCurrent(view)) return;
			// The conversation stays open: a chat often takes more than one message.
			const current = conversations.find((entry) => entry.id === conversation.id) ?? conversation;
			if (current.unread_count > 0 && canEdit) {
				cleared += 1;
				void setState(current, { read: true });
			}
		} catch {
			if (viewGuard.isCurrent(view)) {
				uncertain.add(conversation.id);
				if (!sent) sendErrors.set(conversation.id, m.messages_send_uncertain());
			}
		} finally {
			if (!sent) drafts.set(conversation.id, submittedDraft);
			outgoing.delete(conversation.id);
			sending.delete(conversation.id);
		}
	}

	async function retryMessage(message: DirectMessage) {
		if (retryingMessageId || !selected || replyWindowClosed) return;
		const view = captureConversationMutationView(selected.id);
		retryingMessageId = message.id;
		try {
			const {
				data,
				error: problem,
				response
			} = await client.POST('/messages/{conversation_id}/retry', {
				params: { path: { conversation_id: view.conversationID } },
				body: { workspace_id: view.workspaceID, message_id: message.id }
			});
			if (!settleQueryMutationSession(view.session, response)) return;
			if (problem || !data) {
				if (conversationMutationTargetIsCurrent(view))
					showToast(
						response.status === 409 ? m.messages_retry_unsafe() : m.messages_send_failed(),
						'error'
					);
				return;
			}
			await reconcileSentMessage(
				view,
				inboxQueryKeys.messages(view.workspaceID, view.conversationID, { limit: 200 }),
				data,
				null
			);
		} catch {
			if (conversationMutationTargetIsCurrent(view)) showToast(m.messages_send_failed(), 'error');
		} finally {
			retryingMessageId = '';
		}
	}

	async function collectHistory() {
		if (collectingHistory || !selected) return;
		const view = captureConversationMutationView(selected.id);
		collectingHistory = true;
		try {
			const { error: problem, response } = await client.POST(
				'/messages/{conversation_id}/history',
				{
					params: { path: { conversation_id: view.conversationID } },
					body: { workspace_id: view.workspaceID }
				}
			);
			if (
				!settleQueryMutationSession(view.session, response) ||
				!conversationMutationTargetIsCurrent(view)
			)
				return;
			if (problem) showToast(m.messages_older_page_failed(), 'error');
			else {
				showToast(m.messages_history_queued(), 'success');
			}
		} catch {
			if (conversationMutationTargetIsCurrent(view))
				showToast(m.messages_older_page_failed(), 'error');
		} finally {
			collectingHistory = false;
		}
	}

	function refresh() {
		if (!messagingAllDisabled) return refreshState.run(selectedId);
	}

	type ConversationQueryKey = ReturnType<typeof inboxQueryKeys.conversations>;

	interface ConversationMutationView extends InboxView {
		readonly conversationID: string;
		readonly queryKey: ConversationQueryKey;
	}

	function conversationViewKey() {
		return JSON.stringify([workspaceId, conversationFilters]);
	}

	function captureConversationMutationView(conversationID: string): ConversationMutationView {
		return {
			...viewGuard.capture(),
			conversationID,
			queryKey: inboxQueryKeys.conversations(workspaceId, conversationFilters)
		};
	}

	function conversationMutationTargetIsCurrent(view: ConversationMutationView) {
		return viewGuard.isCurrent(view) && selectedId === view.conversationID;
	}

	async function reconcileSentMessage(
		view: ConversationMutationView,
		queryKey: ReturnType<typeof inboxQueryKeys.messages>,
		message: DirectMessage,
		pendingOlderPage: Promise<unknown> | null
	) {
		const reconcile = () => {
			queryClient.setQueryData<InfiniteData<MessagePage, string>>(queryKey, (current) => {
				if (!current?.pages[0]) return current;
				const pages = [...current.pages];
				pages[0] = {
					...pages[0],
					items: mergeInboxMessages([], [...(pages[0].items ?? []), message])
				};
				return { ...current, pages };
			});
		};
		const apply = () =>
			reconcileQueryMutation(queryClient, view.session, {
				cancel: pendingOlderPage ? undefined : [{ queryKey, exact: true }],
				reconcile,
				invalidate: [{ queryKey, exact: true, refetchType: 'none' }]
			});
		const reconciled = await apply();
		if (pendingOlderPage) {
			void pendingOlderPage
				.then(async () => {
					await reconcileQueryMutation(queryClient, view.session, {
						reconcile,
						invalidate: [{ queryKey, exact: true, refetchType: 'none' }]
					});
				})
				.catch(() => undefined);
		}
		return reconciled;
	}

	function updateConversations(
		queryKey: ConversationQueryKey,
		updateItems: (items: Conversation[]) => Conversation[]
	) {
		updateInfinitePages<ConversationPage>(queryKey, (page) => ({
			...page,
			items: updateItems(page.items ?? [])
		}));
	}

	function retryReads() {
		if (conversationsQuery.isError) void conversationsQuery.refetch();
		if (accountsQuery.isError) void accountsQuery.refetch();
		if (featuresQuery.isError) void featuresQuery.refetch();
	}

	function messageQueryError(cause: unknown) {
		if (cause instanceof InboxMessageQueryError && cause.status === 404) {
			return m.messages_conversation_unavailable();
		}
		return toUserMessage(cause, m.messages_load_failed());
	}

	function showToast(message: string, tone: 'success' | 'error') {
		notify(message, tone, { position: 'top-center' });
	}

	function counterpartLabel(conversation: Conversation) {
		return (
			conversation.counterpart_name ||
			conversation.counterpart_handle ||
			conversation.remote_conversation_id
		);
	}

	function sendStatus(message: DirectMessage, platform: string) {
		switch (message.send_status) {
			case 'queued':
				return m.common_queued();
			case 'sending':
				return m.messages_sending_status();
			case 'sent':
				return m.messages_sent_status();
			case 'failed':
				return m.messages_not_sent();
			case 'ambiguous':
				return m.messages_not_confirmed({ platform: getPlatformName(platform) });
			default:
				return undefined;
		}
	}

	function dateLabel(value: string) {
		const date = new Date(value);
		if (Number.isNaN(date.getTime())) return '';
		return new Intl.DateTimeFormat(getLocaleTag(), {
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		}).format(date);
	}

	function attachments(message: DirectMessage): Attachment[] {
		try {
			const parsed: AttachmentJSONValue = JSON.parse(message.attachments_json);
			if (!Array.isArray(parsed)) return [];
			const result: Attachment[] = [];
			for (const value of parsed) {
				const fields = attachmentFields(value);
				if (!fields) continue;
				const url = String(fields.url) === fields.url ? String(fields.url) : '';
				const type = String(fields.type) === fields.type ? String(fields.type) : '';
				if (!url || !type || !isSafeRemoteURL(url)) continue;
				const attachment: Attachment = { type, url };
				if (String(fields.name) === fields.name) attachment.name = String(fields.name);
				if (String(fields.thumbnail) === fields.thumbnail) {
					attachment.thumbnail = String(fields.thumbnail);
				}
				result.push(attachment);
			}
			return result;
		} catch {
			return [];
		}
	}

	function isSafeRemoteURL(value: string) {
		try {
			const url = new URL(value);
			return url.protocol === 'https:' || url.protocol === 'http:';
		} catch {
			return false;
		}
	}
</script>

<svelte:head>
	<title>{m.common_inbox()} · {appBranding.profile.display_name}</title>
</svelte:head>

<svelte:window onkeydown={handleTriageKey} />

{#snippet navigation()}
	<CommunicationsNavigation active="messages" />
{/snippet}

{#snippet tools()}
	<InboxToolbar
		searchLabel={m.messages_search()}
		{accounts}
		{platformOptions}
		{filters}
		onchange={changeFilters}
		followUp={{ active: followUpOnly, onchange: selectView }}
	/>
{/snippet}

<PageContainer
	title={m.common_inbox()}
	{navigation}
	{tools}
	loading={initialLoading}
	loadingLayout="list"
	loadingItems={6}
	width="wide"
	contentLayout="fill"
	headerActionLayout="inline"
>
	{#snippet actions()}
		<InboxActions
			issues={collectionIssues}
			issuesDescription={m.messages_collection_issues_description()}
			refreshLabel={m.messaging_refresh()}
			refreshTestId="messages-refresh"
			refreshing={refreshState.busy}
			refreshDisabled={!workspaceId || messagingAllDisabled}
			onrefresh={() => void refresh()}
			onshortcuts={() => (shortcutsOpen = true)}
		/>
	{/snippet}

	<div class="flex min-h-0 flex-1 flex-col gap-3">
		<InboxUpdates
			{workspaceId}
			view={querySelectedID ? 'conversation' : 'chats'}
			conversationId={querySelectedID}
			viewKey={conversationViewKey()}
		/>
		{#if backgroundError}
			<InboxRetryNotice message={backgroundError} onretry={retryReads} />
		{/if}

		{#if showMessagingDisabledNotice}
			<InboxFeatureDisabled
				testId="messages"
				reason={messagingReason}
				reconnect={messagingReconnect}
				notice={m.messages_feature_disabled_notice()}
			/>
		{/if}

		{#if error && !messagingAllDisabled}
			<InboxRetryNotice message={error} onretry={() => void conversationsQuery.refetch()} />
		{:else if messagingEmptyIsFeatureDisabled && !selected}
			<InboxFeatureDisabled
				testId="messages"
				reason={messagingReason}
				reconnect={messagingReconnect}
				empty={{ title: m.messages_feature_disabled_title(), iconRole: 'inbox' }}
			/>
		{:else if conversationsQuery.data && conversations.length === 0 && nextCursor && !pageError}
			<p class="py-10 text-center text-sm text-muted-foreground" role="status">
				{m.common_loading()}
			</p>
		{:else if conversationsQuery.data && (conversations.length > 0 || selected || (selectedId && !selection.wide))}
			<InboxPanes
				wide={selection.wide}
				open={Boolean(selectedId)}
				label={m.common_messages()}
				conversationLabel={selected
					? m.inbox_conversation_with({ name: counterpartLabel(selected) })
					: m.common_loading()}
				busy={loading || loadingMore}
				aside={people.aside ? personAside : undefined}
			>
				{#snippet list()}
					<ul class="md:space-y-0.5 max-md:divide-y">
						{#each conversations as conversation (conversation.id)}
							<InboxRow
								id={conversation.id}
								name={counterpartLabel(conversation)}
								platform={conversation.platform}
								avatarUrl={conversation.counterpart_avatar_url}
								preview={conversation.last_message_preview || m.messages_no_content()}
								time={conversation.last_message_at || conversation.created_at}
								now={clock.ms}
								unread={conversation.unread_count > 0}
								mixed={!filters.unreadOnly}
								followUp={hasTimestamp(conversation.follow_up_at)}
								notSent={sendErrors.has(conversation.id)}
								selected={selection.wide && selectedId === conversation.id}
								onopen={(keyboard) => openConversation(conversation.id, keyboard)}
								ondone={canEdit && conversation.unread_count > 0
									? () => finish(conversation)
									: undefined}
								onfollowup={canEdit ? () => toggleFollowUp(conversation) : undefined}
							/>
						{/each}
					</ul>
					{#if pageError}
						<InboxRetryNotice
							message={pageError}
							onretry={() => void conversationsQuery.fetchNextPage()}
						/>
					{:else if nextCursor}
						<div class="flex justify-center py-3">
							<Button
								variant="outline"
								disabled={loadingMore}
								onclick={() => void conversationsQuery.fetchNextPage()}
							>
								{loadingMore ? m.common_loading() : m.messages_load_older_conversations()}
							</Button>
						</div>
					{/if}
				{/snippet}
				{#snippet notice()}
					<UndoNotice message={undo.message} onundo={undo.run} />
				{/snippet}
				{#snippet conversation()}
					{#if selected}
						{@render thread(selected)}
					{:else if messageError}
						<div class="p-4">
							<InboxRetryNotice
								message={messageError}
								onretry={() => void messageQuery.refetch()}
							/>
						</div>
					{/if}
				{/snippet}
			</InboxPanes>
		{:else if conversationsQuery.data}
			{#if accounts.length > 0 && unreadOnly && !platformFilter && !accountFilter && !archived && !search}
				<EmptyState
					themeIconRole="check"
					title={m.common_you_re_all_caught_up()}
					description={cleared === 1
						? m.inbox_cleared_one()
						: cleared > 1
							? m.inbox_cleared({ count: cleared })
							: undefined}
					actionLabel={m.messages_empty_show_all()}
					onAction={() => changeFilters({ ...filters, unreadOnly: false })}
					size="lg"
				/>
			{:else if accounts.length > 0 && followUpOnly && !platformFilter && !accountFilter && !archived && !search}
				<EmptyState
					themeIconRole="time"
					title={m.engagement_follow_up_empty_title()}
					description={m.messages_follow_up_empty_description()}
					actionLabel={m.messages_empty_show_all()}
					onAction={() => selectView('all')}
					size="lg"
				/>
			{:else if accounts.length > 0 && hasConversationFilters}
				<EmptyState
					themeIconRole="inbox"
					title={archived ? m.messages_archived_empty_title() : m.messages_filtered_empty_title()}
					actionLabel={m.common_clear_filters()}
					onAction={() => changeFilters({ ...initialInboxFilters, unreadOnly: false })}
					size="lg"
				/>
			{:else if noAccounts}
				<EmptyState
					themeIconRole="inbox"
					title={m.messages_empty_title()}
					description={m.messages_empty_body()}
					actionLabel={m.common_connect_an_account()}
					actionHref="/settings?tab=accounts"
					size="lg"
				>
					{#snippet picture()}<EmptyPicture of="inbox" />{/snippet}
				</EmptyState>
			{:else}
				<EmptyState
					themeIconRole="inbox"
					title={m.messages_empty_title()}
					actionLabel={accounts.length === 0
						? m.common_connect_an_account()
						: messagingAllDisabled
							? undefined
							: m.messaging_refresh()}
					actionHref={accounts.length === 0 ? '/settings?tab=accounts' : undefined}
					onAction={accounts.length === 0 || messagingAllDisabled
						? undefined
						: () => void refresh()}
					size="lg"
				/>
			{/if}
			<div
				class="fixed inset-x-3 bottom-[calc(var(--mobile-bottom-nav-clearance,0px)+0.75rem)] z-30 mx-auto max-w-sm"
			>
				<UndoNotice message={undo.message} onundo={undo.run} />
			</div>
		{/if}
	</div>
</PageContainer>

{#snippet thread(conversation: Conversation)}
	{@const issue = collectionIssues.find(
		(candidate) => candidate.accountId === conversation.social_account_id
	)}
	{@const draft = drafts.get(conversation.id) ?? ''}
	<ConversationHeader
		name={counterpartLabel(conversation)}
		handle={conversation.counterpart_handle}
		platform={conversation.platform}
		avatarUrl={conversation.counterpart_avatar_url}
		waiting={conversation.unread_count > 0 ||
			((unreadOnly || followUpOnly) && !touched.has(conversation.id))}
		disabled={!canEdit}
		onback={selection.wide ? undefined : () => leaveConversation(conversation.id)}
		ondone={() => finish(conversation)}
		onreopen={() => change(conversation, { read: false }, m.engagement_unread_success())}
	>
		{#snippet actions()}
			{@const flagged = hasTimestamp(conversation.follow_up_at)}
			{@const followUpLabel = flagged
				? m.engagement_follow_up_clear()
				: m.engagement_follow_up_flag()}
			<Button
				variant="ghost"
				size="icon-sm"
				class="max-md:hidden"
				aria-label={followUpLabel}
				aria-keyshortcuts="f"
				aria-pressed={flagged}
				title={followUpLabel}
				disabled={!canEdit}
				onclick={() => toggleFollowUp(conversation)}
			>
				<ThemeIcon role="time" class={flagged ? 'size-4 text-primary' : 'size-4'} />
			</Button>
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props })}
						<Button
							{...props}
							variant="ghost"
							size="icon-sm"
							class="max-md:size-11"
							aria-label={m.engagement_more_item_actions({
								author: counterpartLabel(conversation)
							})}
						>
							<ThemeIcon role="more-horizontal" class="size-4" />
						</Button>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content align="end" class="w-56">
					<!-- On a phone the name needs the room; a swipe on the row does this too. -->
					<DropdownMenu.Item
						class="md:hidden"
						disabled={!canEdit}
						onSelect={() => toggleFollowUp(conversation)}
					>
						<ThemeIcon role="time" class="size-4" />{followUpLabel}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						disabled={!canEdit}
						onSelect={() => {
							const restoring = hasTimestamp(conversation.archived_at);
							change(
								conversation,
								{ archived: !restoring },
								restoring ? m.engagement_restored_success() : m.engagement_archived_success()
							);
						}}
					>
						<ThemeIcon
							role={hasTimestamp(conversation.archived_at) ? 'inbox' : 'archive'}
							class="size-4"
						/>
						{hasTimestamp(conversation.archived_at) ? m.messages_restore() : m.messages_archive()}
					</DropdownMenu.Item>
					{#if noteLabel}
						<DropdownMenu.Item onSelect={() => people.person && notes.begin(people.person)}>
							<ThemeIcon role="edit" class="size-4" />{noteLabel}
						</DropdownMenu.Item>
					{/if}
					{#if conversation.unread_count === 0}
						<DropdownMenu.Item
							disabled={!canEdit}
							onSelect={() => change(conversation, { read: false }, m.engagement_unread_success())}
						>
							<ThemeIcon role="mail" class="size-4" />{m.engagement_mark_unread()}
						</DropdownMenu.Item>
					{/if}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		{/snippet}
	</ConversationHeader>
	{@render personStrip()}

	<div
		class="relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-3 py-4 md:px-4"
		aria-busy={loadingMessages || loadingOlderMessages}
		bind:this={messageViewport}
		onscroll={trackMessageScroll}
		data-testid="message-history"
	>
		{#if messageError}
			<InlineNotice tone="error" message={messageError}>
				{#if messageErrorReference}
					<p class="mt-1 font-mono text-xs">
						{m.messages_error_reference({ id: messageErrorReference })}
					</p>
				{/if}
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={() => void messageQuery.refetch()}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{:else if !loadingMessages}
			{#if messageBackgroundError}
				<InboxRetryNotice
					message={messageBackgroundError}
					onretry={() => void messageQuery.refetch()}
				/>
			{/if}
			{#if issue}
				<InlineNotice tone="warning" size="compact" message={issue.title}>
					{#snippet actions()}
						{#if issue.action}
							<Button
								href={issue.action.href}
								onclick={issue.action.onclick}
								disabled={issue.action.disabled}
								variant="outline"
								size="sm">{issue.action.label}</Button
							>
						{/if}
					{/snippet}
				</InlineNotice>
			{/if}
			{#if messageNextCursor || olderMessageError}
				<div class="flex flex-col items-center gap-2" {@attach observeOlderMessages}>
					{#if olderMessageError}
						<InboxRetryNotice message={olderMessageError} onretry={loadOlderMessages} />
					{:else}
						<Button
							variant="ghost"
							size="sm"
							disabled={loadingOlderMessages}
							onclick={loadOlderMessages}
						>
							{loadingOlderMessages ? m.common_loading() : m.messages_load_older_messages()}
						</Button>
					{/if}
				</div>
			{:else if messagePage?.history_available}
				<div class="flex justify-center">
					<Button variant="ghost" size="sm" onclick={collectHistory} disabled={collectingHistory}
						>{collectingHistory ? m.common_loading() : m.messages_load_older_messages()}</Button
					>
				</div>
			{/if}
			<!-- A short chat rests on the reply field, where the eye already is. -->
			<div class="mt-auto space-y-3">
				{#each messages as message, index (message.id)}
					{@const deleted = hasTimestamp(message.deleted_at)}
					<div data-message-id={message.id}>
						<ThreadBubble
							ours={message.direction === 'outbound'}
							body={deleted ? '' : message.body}
							placeholder={deleted ? m.engagement_deleted_item() : m.messages_no_content()}
							attachments={deleted ? [] : attachments(message)}
							time={message.remote_created_at || message.created_at}
							now={clock.ms}
							status={message.send_status === 'sent' && index < messages.length - 1
								? undefined
								: sendStatus(message, conversation.platform)}
							failed={message.send_status === 'failed' || message.send_status === 'ambiguous'}
							unconfirmed={message.send_status === 'ambiguous'}
						>
							{#if message.send_status === 'failed'}
								<div class="flex max-w-[88%] flex-wrap items-center justify-end gap-2">
									{#if message.error_message}
										<p class="text-xs text-destructive">{message.error_message}</p>
									{/if}
									{#if !replyWindowClosed}
										<Button
											variant="outline"
											size="sm"
											onclick={() => void retryMessage(message)}
											disabled={Boolean(retryingMessageId)}>{m.common_retry()}</Button
										>
									{/if}
								</div>
							{/if}
						</ThreadBubble>
					</div>
				{/each}
				{#if outgoing.has(conversation.id)}
					{@const waiting = outgoing.get(conversation.id)!}
					<ThreadBubble
						ours
						body={waiting.body}
						time={waiting.at}
						now={clock.ms}
						status={m.messages_sending_status()}
						unconfirmed
					/>
				{/if}
			</div>
		{:else}
			<!-- Most threads arrive before this is worth reading. -->
			<p
				class="m-auto animate-in text-sm text-muted-foreground fill-mode-backwards [animation-delay:400ms] fade-in"
				role="status"
			>
				{m.common_loading()}
			</p>
		{/if}
	</div>

	<ReplyBar
		bind:value={() => draft, (value) => drafts.set(conversation.id, value)}
		placeholder={m.messages_reply_placeholder()}
		sendLabel={uncertain.has(conversation.id) ? m.common_retry() : m.messages_send()}
		note={replyWindowEnds
			? m.messages_window_until({ date: dateLabel(replyWindowEnds) })
			: undefined}
		canSend={Boolean(draft.trim())}
		sending={sending.has(conversation.id)}
		error={sendErrors.get(conversation.id)}
		blocked={replyBlocked(conversation)}
		enterSends
		onsend={() => void sendMessage()}
		onescape={() => leaveConversation(conversation.id)}
	>
		{#snippet notice()}
			{#if hasNewMessages}
				<div class="absolute inset-x-0 bottom-full mb-3 flex justify-center">
					<Button
						variant="outline"
						size="sm"
						class="shadow-md"
						onclick={() => void scrollToLatestMessage(`${workspaceId}:${selectedId}`)}
						>{m.messages_new_messages()}</Button
					>
				</div>
			{:else if !selection.wide}
				<div class="absolute inset-x-3 bottom-full mx-auto mb-3 max-w-sm">
					<UndoNotice message={undo.message} onundo={undo.run} />
				</div>
			{/if}
		{/snippet}
	</ReplyBar>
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
