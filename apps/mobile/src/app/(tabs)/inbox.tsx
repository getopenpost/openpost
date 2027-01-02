import { InboxSessionBoundary } from "@/components/inbox/session-boundary";
import { useCallback, useMemo, useState } from "react";
import { AccessibilityInfo, RefreshControl, SectionList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useIsFocused } from "expo-router/react-navigation";
import { usePendingAction } from "@/lib/use-pending-action";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  conversationsQueryOptions,
  engagementQueryOptions,
  inboxQueryKeys,
  messagesQueryOptions,
} from "@openpost/query-catalog";
import { Screen, BodyText, Button } from "@/components/ui";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { InboxItemActions, type InboxItemChange } from "@/components/inbox/item-actions";
import { ChatFocusReply, CommentFocusReply } from "@/components/inbox/focus-reply";
import { InboxEmpty, InboxHeading, InboxPlaceholder } from "@/components/inbox/list-states";
import { InboxFocusCard, InboxRow } from "@/components/inbox/row";
import { RoundButton } from "@/components/round-button";
import { useTabBarSpace } from "@/components/tabs/tab-shell";
import { UndoBar } from "@/components/undo-bar";
import { AccountNotice, XMessagingRecovery } from "@/components/inbox/account-recovery";
import { PageHeader } from "@/components/page-header";
import { Segments } from "@/components/segments";
import {
  InboxFilter,
  InboxSearch,
  accountLabel,
  filterLabel,
  type ActivityKind,
  type InboxStatus,
} from "@/components/inbox/controls";
import { setArchiveChange, useArchiveChange } from "@/lib/inbox/undo";
import { useDraftTexts } from "@/lib/inbox/use-draft-texts";
import { useRememberedView } from "@/lib/use-remembered-view";
import { QueryNotice } from "@/components/query-state";
import { useAccounts, useWorkspaceCapabilities, useWorkspaceId } from "@/lib/queries";
import {
  mobileInboxAPI,
  setConversationState,
  setCommentState,
  markMatchingCommentsRead,
} from "@/lib/inbox/api";
import { itemName } from "@/lib/inbox/item-name";
import { inboxSections, isChat, type InboxItem, type InboxSection } from "@/lib/inbox/waiting";
import { lastSuccessfulSync } from "@/lib/inbox/refresh";
import { useInboxOnline } from "@/lib/inbox/connection";
import { useInboxRefresh } from "@/lib/inbox/use-refresh";
import { useInboxUpdates } from "@/lib/inbox/lifecycle";
import { formatDateTime, platformKey } from "@/lib/format";
import { cardPresentation, useNativeTheme } from "@/theme";
import { captureApiRequestIdentity, apiRequestIdentityIsCurrent } from "@/lib/api/client";

export default function InboxScreen() {
  const workspaceId = useWorkspaceId();
  return (
    <InboxSessionBoundary>
      <InboxContent key={workspaceId} workspaceId={workspaceId ?? ""} />
    </InboxSessionBoundary>
  );
}
/** Between two cards that belong together. */
const CARD_GAP = 10;
const SECTION_GAP = 24;
const INBOX_VIEWS = ["chats", "comments"] as const;
function InboxContent({ workspaceId }: { workspaceId: string }) {
  const { manifest } = useNativeTheme();
  const { colors, spacing, typography } = manifest;
  const barSpace = useTabBarSpace();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const accounts = useAccounts();
  const canEdit = !!useWorkspaceCapabilities()?.can_edit;
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<InboxStatus>("all");
  const [accountId, setAccountId] = useState("");
  const [kind, setKind] = useState<ActivityKind>("");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [heldId, setHeldId] = useState<string | null>(null);
  const [acting, setActing] = useState<InboxItem | null>(null);
  const [markingRead, setMarkingRead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undo = useArchiveChange(workspaceId);
  const { pending: archiving, run: runArchive } = usePendingAction();
  const { select: selectRememberedView, value: view } = useRememberedView({
    allowedValues: INBOX_VIEWS,
    key: `inbox-view-${workspaceId}`,
    onPersistError: () => setError("Could not remember Inbox view."),
  });
  const online = useInboxOnline();
  const liveError = useInboxUpdates(view);
  const filters = {
    accountId,
    archived: filter === "archived",
    unreadOnly: filter === "unread",
    followUpOnly: filter === "follow-up",
    search: view === "chats" ? query : "",
    limit: 50,
  };
  const chats = useInfiniteQuery({
    ...conversationsQueryOptions(mobileInboxAPI, workspaceId, filters),
    enabled: !!workspaceId && view === "chats",
  });
  const comments = useInfiniteQuery({
    ...engagementQueryOptions(mobileInboxAPI, workspaceId, { ...filters, kind: kind || undefined }),
    enabled: !!workspaceId && view === "comments",
  });
  const activeQuery = view === "chats" ? chats : comments;
  const items = useMemo((): InboxItem[] => {
    const pages: readonly { items: InboxItem[] | null }[] =
      (view === "chats" ? chats.data?.pages : comments.data?.pages) ?? [];
    return [
      ...new Map(pages.flatMap((page) => page.items ?? []).map((row) => [row.id, row])).values(),
    ];
  }, [view, chats.data, comments.data]);
  const filtered = filter !== "all" || !!accountId || (view === "comments" && !!kind);
  const narrowed = filtered || searching;
  const firstPage = activeQuery.data?.pages[0]?.items?.length ?? 0;
  const sections = useMemo(
    (): InboxSection[] =>
      narrowed
        ? items.length
          ? [{ key: "earlier", data: items }]
          : []
        : inboxSections({ firstPage, heldId, items, now: activeQuery.dataUpdatedAt }),
    [narrowed, items, firstPage, heldId, activeQuery.dataUpdatedAt],
  );
  const syncStates =
    view === "chats" ? chats.data?.pages[0]?.sync_states : comments.data?.pages[0]?.sync_states;
  const syncIssues = [
    ...new Map(
      syncStates
        ?.filter(
          (state) =>
            (!accountId || state.social_account_id === accountId) &&
            (state.error_message || state.status === "failed" || state.status === "unavailable"),
        )
        .map((state) => [state.social_account_id, state]) ?? [],
    ).values(),
  ];
  const syncIssue = syncIssues[0];
  const successfulAt = lastSuccessfulSync(syncStates, accountId);
  const refresh = useInboxRefresh({
    workspaceId,
    view,
    viewKey: `${view}:${filter}:${accountId}:${kind}`,
    canEdit,
    reloadStored: activeQuery.refetch,
  });
  const updateItem = useCallback(
    (kind: "chat" | "comment", id: string, change: InboxItemChange, undoable: boolean) => {
      if (!canEdit) return;
      void runArchive(async () => {
        const identity = captureApiRequestIdentity();
        setError(null);
        try {
          if (kind === "chat") await setConversationState(workspaceId, id, change, canEdit);
          else await setCommentState(workspaceId, id, change, canEdit);
          if (!apiRequestIdentityIsCurrent(identity)) return;
          const { archived } = change;
          if (archived !== undefined)
            setArchiveChange(undoable ? { workspaceId, kind, id, archived } : null);
          await Promise.all([
            queryClient.invalidateQueries({
              queryKey:
                kind === "chat"
                  ? inboxQueryKeys.conversationsRoot(workspaceId)
                  : inboxQueryKeys.engagementRoot(workspaceId),
            }),
            queryClient.invalidateQueries({ queryKey: inboxQueryKeys.summary(workspaceId) }),
          ]);
        } catch (cause) {
          if (apiRequestIdentityIsCurrent(identity))
            setError(cause instanceof Error ? cause.message : "Could not update Inbox");
        }
      });
    },
    [canEdit, queryClient, runArchive, workspaceId],
  );
  const updateArchive = useCallback(
    (kind: "chat" | "comment", id: string, archived: boolean, previous: boolean | null) =>
      updateItem(kind, id, { archived }, previous !== null),
    [updateItem],
  );
  async function markAllRead() {
    if (!canEdit || !workspaceId) return;
    const identity = captureApiRequestIdentity();
    const result = await markMatchingCommentsRead(workspaceId, accountId, false, kind || undefined);
    if (!apiRequestIdentityIsCurrent(identity)) return;
    AccessibilityInfo.announceForAccessibility(`Marked ${result.updated_count} as read`);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: inboxQueryKeys.engagementRoot(workspaceId) }),
      queryClient.invalidateQueries({ queryKey: inboxQueryKeys.summary(workspaceId) }),
    ]);
  }
  /** Ask for a chat as the finger lands, so its messages are usually there when it opens. */
  const prefetch = useCallback(
    (conversationId: string) =>
      void queryClient.prefetchInfiniteQuery(
        messagesQueryOptions(mobileInboxAPI, workspaceId, conversationId, { limit: 50 }),
      ),
    [queryClient, workspaceId],
  );
  const clearArchiveChange = useCallback(() => setArchiveChange(null), []);
  function clearFilters() {
    setFilter("all");
    setAccountId("");
    setKind("");
  }
  const selectedAccount = accounts.data?.find((account) => account.id === accountId);
  const names = useMemo(
    () =>
      new Map(
        accounts.data?.map((account) => [
          account.id,
          {
            name: account.alias || account.account_username,
            // The network mark already tells accounts apart, unless two share a network.
            shared:
              accounts.data.filter(
                (other) => platformKey(other.platform) === platformKey(account.platform),
              ).length > 1,
          },
        ]),
      ),
    [accounts.data],
  );
  const hold = useCallback(
    (id: string, held: boolean) =>
      setHeldId((current) => (held ? id : current === id ? null : current)),
    [],
  );
  const markAnswered = useCallback(
    (id: string) => updateItem("chat", id, { read: true }, false),
    [updateItem],
  );
  const archivedView = filter === "archived";
  const archiveEnabled = canEdit && !archiving;
  const chatIds = useMemo(() => items.flatMap((item) => (isChat(item) ? [item.id] : [])), [items]);
  const drafts = useDraftTexts(workspaceId, chatIds);
  const renderItem = useCallback(
    ({ index, item, section }: { index: number; item: InboxItem; section: InboxSection }) => {
      const account = names.get(item.social_account_id);
      const row = {
        item,
        account: account?.name || "Connected account",
        showAccount: !!account?.shared && !accountId,
        archived: isChat(item) ? archivedView : !!item.archived_at,
        enabled: archiveEnabled,
        onActions: setActing,
        onArchive: updateArchive,
        prefetch,
      };
      if (section.key !== "focus")
        return (
          <InboxRow
            {...row}
            draft={drafts.get(item.id)}
            first={index === 0}
            last={index === section.data.length - 1}
          />
        );
      const reply = { active: focused, onHold: hold, workspaceId };
      return (
        <InboxFocusCard key={item.id} {...row}>
          {!canEdit ? null : isChat(item) ? (
            <ChatFocusReply {...reply} chat={item} onAnswered={markAnswered} />
          ) : (
            <CommentFocusReply {...reply} comment={item} />
          )}
        </InboxFocusCard>
      );
    },
    [
      names,
      accountId,
      archivedView,
      archiveEnabled,
      drafts,
      updateArchive,
      prefetch,
      focused,
      hold,
      workspaceId,
      canEdit,
      markAnswered,
    ],
  );
  const waitingCount = sections.reduce(
    (count, { data, key }) => (key === "earlier" ? count : count + data.length),
    0,
  );
  const heading = (section: InboxSection) => {
    if (section.key === "earlier")
      return filtered
        ? {
            label: filterLabel({ account: selectedAccount, kind, status: filter }),
            onClear: clearFilters,
          }
        : sections.length > 1
          ? { label: "Earlier" }
          : undefined;
    // The rows after the first card belong to the same heading.
    return section === sections[0]
      ? { label: "Waiting for you", count: activeQuery.hasNextPage ? undefined : waitingCount }
      : undefined;
  };
  const filterCount = (filter !== "all" ? 1 : 0) + (accountId ? 1 : 0) + (kind ? 1 : 0);
  const actions = (
    <>
      {view === "chats" ? (
        <RoundButton
          active={searching}
          icon="search"
          label="Search chats"
          onPress={() => setSearching(true)}
        />
      ) : canEdit && filter !== "archived" && items.some((item) => !item.read_at) ? (
        <RoundButton icon="check" label="Mark all as read" onPress={() => setMarkingRead(true)} />
      ) : null}
      <RoundButton
        active={filtered}
        icon="filter"
        label={filterCount ? `Filter, ${filterCount} on` : "Filter"}
        onPress={() => setFiltering(true)}
      />
    </>
  );
  const controls = (
    <View style={{ paddingBottom: spacing.small, paddingHorizontal: spacing.large }}>
      {searching ? (
        <InboxSearch
          placeholder={filter === "archived" ? "Search archived chats" : "Search chats"}
          onSearch={setQuery}
          onClose={() => {
            setSearching(false);
            setQuery("");
          }}
        />
      ) : (
        <Segments
          values={[
            { value: "chats", label: "Chats" },
            { value: "comments", label: "Activity" },
          ]}
          selected={view}
          onSelect={(value) => {
            selectRememberedView(value);
            setFilter("all");
            setKind("");
            setHeldId(null);
          }}
        />
      )}
    </View>
  );
  const syncedAccount = (state: (typeof syncIssues)[number]) =>
    accountLabel(accounts.data?.find((account) => account.id === state.social_account_id) ?? state);
  const header = (
    <View style={{ gap: spacing.small }}>
      {syncIssue && !searching ? (
        <View style={[cardPresentation(manifest), { marginBottom: spacing.large, padding: 14 }]}>
          <AccountNotice
            accountId={syncIssue.social_account_id}
            workspaceId={workspaceId}
            title={
              syncIssues.length > 1
                ? `${syncIssues.length} accounts need attention`
                : syncedAccount(syncIssue)
            }
            message={
              syncIssues.length > 1
                ? "New items may not arrive."
                : syncIssue.error_message || "New items are not arriving. Check its settings."
            }
            action={
              syncIssues.every(
                (state) =>
                  state.status === "permission_required" ||
                  state.error_code === "authentication" ||
                  state.error_code === "missing_scope",
              )
                ? "Reconnect"
                : "Settings"
            }
          />
        </View>
      ) : view === "chats" && selectedAccount?.platform === "x" ? (
        <XMessagingRecovery accountId={accountId} workspaceId={workspaceId} />
      ) : null}
      {refresh.notice ? (
        <BodyText accessibilityLiveRegion="polite">{refresh.notice}</BodyText>
      ) : null}
      {error ? <QueryNotice message={error} /> : null}
      {online ? null : (
        <BodyText accessibilityLiveRegion="polite">You’re offline. Showing saved items.</BodyText>
      )}
      {activeQuery.isPending ? (
        <InboxPlaceholder offline={activeQuery.fetchStatus === "paused"} />
      ) : null}
      {activeQuery.isError ? (
        <QueryNotice
          message={
            activeQuery.error instanceof Error ? activeQuery.error.message : "Could not load Inbox"
          }
          retry={() => void activeQuery.refetch()}
        />
      ) : null}
    </View>
  );
  return (
    <Screen>
      <PageHeader title="Inbox" actions={actions} />
      {controls}
      <SectionList<InboxItem, InboxSection>
        key={view}
        sections={sections}
        keyExtractor={(item) => item.id}
        stickySectionHeadersEnabled={false}
        initialNumToRender={10}
        ListHeaderComponent={header}
        renderSectionHeader={({ section }) => {
          const title = heading(section);
          const top =
            section === sections[0]
              ? spacing.extraSmall
              : section.key === "waiting"
                ? CARD_GAP
                : SECTION_GAP;
          return (
            <View style={{ paddingTop: top }}>{title ? <InboxHeading {...title} /> : null}</View>
          );
        }}
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingBottom: spacing.large + barSpace,
          paddingHorizontal: spacing.large,
          // Room for the shadow some themes draw around a card.
          paddingTop: spacing.small,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refresh.refreshing}
            onRefresh={() => void refresh.refresh()}
            tintColor={colors.onSurfaceVariant}
          />
        }
        onEndReached={() => {
          if (activeQuery.hasNextPage && !activeQuery.isFetchingNextPage)
            void activeQuery.fetchNextPage();
        }}
        ListFooterComponent={
          <View style={{ gap: spacing.small, paddingTop: spacing.large }}>
            {activeQuery.hasNextPage ? (
              <Button
                title={activeQuery.isFetchingNextPage ? "Loading…" : "Load more"}
                loading={activeQuery.isFetchingNextPage}
                intent="ordinary"
                onPress={() => void activeQuery.fetchNextPage()}
              />
            ) : null}
            <BodyText style={[typography.labelMedium, { textAlign: "center" }]}>
              {liveError && online
                ? "Reconnecting to Inbox…"
                : successfulAt
                  ? `Last synced ${formatDateTime(successfulAt)}`
                  : "Not synced yet. Showing saved items."}
            </BodyText>
          </View>
        }
        ListEmptyComponent={
          activeQuery.isPending || activeQuery.isError ? null : query ? (
            <InboxEmpty
              icon="search"
              title="No matching chats"
              action={
                filter === "archived"
                  ? undefined
                  : { label: "Search archived", onPress: () => setFilter("archived") }
              }
            />
          ) : filtered ? (
            <InboxEmpty
              icon={filter === "unread" ? "check" : "filter"}
              tone={filter === "unread" ? "green" : "neutral"}
              title={
                filter === "unread"
                  ? "You’re caught up"
                  : filter === "follow-up"
                    ? "Nothing to follow up"
                    : filter === "archived"
                      ? "Nothing archived"
                      : "Nothing here yet"
              }
              action={{ label: "Clear filters", onPress: clearFilters }}
            />
          ) : (
            <InboxEmpty
              icon="chat"
              tone="blue"
              title={view === "chats" ? "No chats yet" : "No activity yet"}
            />
          )
        }
        renderItem={renderItem}
      />
      {filtering ? (
        <InboxFilter
          accounts={accounts.data ?? []}
          accountId={accountId}
          onAccount={setAccountId}
          kind={view === "comments" ? kind : undefined}
          onKind={setKind}
          onStatus={setFilter}
          status={filter}
          onDismiss={() => setFiltering(false)}
        />
      ) : null}
      {undo && canEdit ? (
        <View
          style={{
            bottom: insets.bottom + barSpace + spacing.small,
            end: spacing.large,
            position: "absolute",
            start: spacing.large,
          }}
        >
          <UndoBar
            key={`${undo.id}:${undo.archived}`}
            message={`${undo.kind === "chat" ? "Chat" : "Item"} ${undo.archived ? "archived" : "reopened"}`}
            disabled={archiving}
            onUndo={() => updateArchive(undo.kind, undo.id, !undo.archived, null)}
            onExpire={clearArchiveChange}
          />
        </View>
      ) : null}
      {acting ? (
        <InboxItemActions
          title={itemName(acting)}
          unread={isChat(acting) ? acting.unread_count > 0 : !acting.read_at}
          followUp={!!acting.follow_up_at}
          archived={isChat(acting) ? archivedView : !!acting.archived_at}
          onChange={(change) =>
            updateItem(isChat(acting) ? "chat" : "comment", acting.id, change, true)
          }
          onDismiss={() => setActing(null)}
        />
      ) : null}
      <ConfirmDrawer
        open={markingRead}
        title="Mark all as read?"
        body={`${kind ? `Unread ${kind}s` : "All unread activity"}${
          selectedAccount ? ` for ${accountLabel(selectedAccount)}` : ""
        } will be read for everyone in this workspace.`}
        confirmLabel="Mark all as read"
        intent="focal"
        errorMessage="Could not mark these as read. Try again."
        onConfirm={markAllRead}
        onDismiss={() => setMarkingRead(false)}
      />
    </Screen>
  );
}
