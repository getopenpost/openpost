import { InboxSessionBoundary } from "@/components/inbox/session-boundary";
import { useCallback, useMemo, useState } from "react";
import { AccessibilityInfo, FlatList, RefreshControl, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { usePendingAction } from "@/lib/use-pending-action";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  conversationsQueryOptions,
  engagementQueryOptions,
  inboxQueryKeys,
  messagesQueryOptions,
} from "@openpost/query-catalog";
import { Screen, BodyText, Button, EmptyState, IconButton } from "@/components/ui";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { InboxItemActions, type InboxItemChange } from "@/components/inbox/item-actions";
import { InboxRow } from "@/components/inbox/row";
import { UndoBar } from "@/components/undo-bar";
import { AccountNotice, XMessagingRecovery } from "@/components/inbox/account-recovery";
import { WorkspaceHeader } from "@/components/workspace-header";
import { Segments } from "@/components/segments";
import {
  InboxDivider,
  InboxFilter,
  InboxSearch,
  InboxStatusTabs,
  accountLabel,
  type ActivityKind,
} from "@/components/inbox/controls";
import { setArchiveChange, useArchiveChange } from "@/lib/inbox/undo";
import { useDraftTexts } from "@/lib/inbox/use-draft-texts";
import { useRememberedView } from "@/lib/use-remembered-view";
import { DelayedQueryPlaceholder, QueryNotice } from "@/components/query-state";
import { useAccounts, useWorkspaceCapabilities, useWorkspaceId } from "@/lib/queries";
import {
  mobileInboxAPI,
  setConversationState,
  setCommentState,
  markMatchingCommentsRead,
  type Conversation,
  type Comment,
} from "@/lib/inbox/api";
import { lastSuccessfulSync } from "@/lib/inbox/refresh";
import { useInboxRefresh } from "@/lib/inbox/use-refresh";
import { useInboxUpdates } from "@/lib/inbox/lifecycle";
import { formatDateTime, platformKey } from "@/lib/format";
import { NATIVE_CONTROL_METRICS, useNativeTheme } from "@/theme";
import { captureApiRequestIdentity, apiRequestIdentityIsCurrent } from "@/lib/api/client";

export default function InboxScreen() {
  const workspaceId = useWorkspaceId();
  return (
    <InboxSessionBoundary>
      <InboxContent key={workspaceId} workspaceId={workspaceId ?? ""} />
    </InboxSessionBoundary>
  );
}
const INBOX_VIEWS = ["chats", "comments"] as const;
function InboxContent({ workspaceId }: { workspaceId: string }) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const insets = useSafeAreaInsets();
  const accounts = useAccounts();
  const canEdit = !!useWorkspaceCapabilities()?.can_edit;
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<"all" | "unread" | "follow-up" | "archived">("all");
  const [accountId, setAccountId] = useState("");
  const [kind, setKind] = useState<ActivityKind>("");
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [acting, setActing] = useState<Conversation | Comment | null>(null);
  const [markingRead, setMarkingRead] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undo = useArchiveChange(workspaceId);
  const { pending: archiving, run: runArchive } = usePendingAction();
  const { select: selectRememberedView, value: view } = useRememberedView({
    allowedValues: INBOX_VIEWS,
    key: `inbox-view-${workspaceId}`,
    onPersistError: () => setError("Could not remember Inbox view."),
  });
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
  const chatItems = useMemo(
    () => [
      ...new Map(
        chats.data?.pages.flatMap((page) => page.items ?? []).map((row) => [row.id, row]) ?? [],
      ).values(),
    ],
    [chats.data],
  );
  const commentItems = useMemo(
    () => [
      ...new Map(
        comments.data?.pages.flatMap((page) => page.items ?? []).map((row) => [row.id, row]) ?? [],
      ).values(),
    ],
    [comments.data],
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
  const filtered = !!accountId || (view === "comments" && !!kind);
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
  const archivedView = filter === "archived";
  const archiveEnabled = canEdit && !archiving;
  const chatIds = useMemo(() => chatItems.map((chat) => chat.id), [chatItems]);
  const drafts = useDraftTexts(workspaceId, chatIds);
  const renderItem = useCallback(
    ({ item }: { item: Conversation | Comment }) => {
      const account = names.get(item.social_account_id);
      return (
        <InboxRow
          item={item}
          account={account?.name || "Connected account"}
          showAccount={!!account?.shared && !accountId}
          archived={"counterpart_name" in item ? archivedView : !!item.archived_at}
          archiveEnabled={archiveEnabled}
          draft={drafts.get(item.id)}
          onActions={setActing}
          onArchive={updateArchive}
          prefetch={prefetch}
        />
      );
    },
    [names, accountId, archivedView, archiveEnabled, drafts, updateArchive, prefetch],
  );
  const controls = (
    <View
      style={{
        gap: spacing.small,
        paddingHorizontal: spacing.large,
        paddingVertical: spacing.small,
      }}
    >
      <Segments
        values={[
          { value: "chats", label: "Chats" },
          { value: "comments", label: "Activity" },
        ]}
        selected={view}
        onSelect={(value) => {
          selectRememberedView(value);
          setFilter("all");
          setSearching(false);
          setQuery("");
        }}
      />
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
        <View
          style={{
            alignItems: "center",
            flexDirection: "row",
            gap: spacing.extraSmall,
            minHeight: NATIVE_CONTROL_METRICS.textFieldMinHeight,
          }}
        >
          <View style={{ flex: 1 }}>
            <InboxStatusTabs
              values={[
                { value: "all", label: "All" },
                { value: "unread", label: "Unread" },
                { value: "follow-up", label: "Follow-up" },
                { value: "archived", label: "Archived" },
              ]}
              selected={filter}
              onSelect={setFilter}
            />
          </View>
          {view === "chats" ? (
            <IconButton label="Search chats" role="search" onPress={() => setSearching(true)} />
          ) : canEdit && filter !== "archived" && commentItems.some((item) => !item.read_at) ? (
            <IconButton
              label="Mark all as read"
              role="check"
              onPress={() => setMarkingRead(true)}
            />
          ) : null}
          <InboxFilter
            accounts={accounts.data ?? []}
            accountId={accountId}
            onAccount={setAccountId}
            kind={view === "comments" ? kind : undefined}
            onKind={setKind}
          />
        </View>
      )}
    </View>
  );
  const syncedAccount = (state: (typeof syncIssues)[number]) =>
    accountLabel(accounts.data?.find((account) => account.id === state.social_account_id) ?? state);
  const header = (
    <View
      style={{ gap: spacing.small, paddingBottom: spacing.small, paddingHorizontal: spacing.large }}
    >
      {syncIssue && !searching ? (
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
              ? "New items may not arrive until they are fixed."
              : syncIssue.error_message || "New items are not arriving. Check its settings."
          }
          action={
            syncIssues.every(
              (state) =>
                state.error_code === "authentication" || state.error_code === "missing_scope",
            )
              ? "Reconnect"
              : "Settings"
          }
        />
      ) : view === "chats" && selectedAccount?.platform === "x" ? (
        <XMessagingRecovery accountId={accountId} workspaceId={workspaceId} />
      ) : null}
      {refresh.notice ? (
        <BodyText accessibilityLiveRegion="polite">{refresh.notice}</BodyText>
      ) : null}
      {error ? <QueryNotice message={error} /> : null}
      {liveError ? (
        <BodyText accessibilityLiveRegion="polite">Reconnecting to Inbox…</BodyText>
      ) : null}
      <DelayedQueryPlaceholder
        pending={activeQuery.isPending}
        shape="list"
        offline={activeQuery.fetchStatus === "paused"}
      />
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
      <WorkspaceHeader />
      {controls}
      <FlatList<Conversation | Comment>
        key={view}
        data={view === "chats" ? chatItems : commentItems}
        ListHeaderComponent={header}
        ItemSeparatorComponent={InboxDivider}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: spacing.large }}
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
          <View style={{ gap: 8, paddingHorizontal: spacing.large, paddingTop: 12 }}>
            {activeQuery.hasNextPage ? (
              <Button
                title={activeQuery.isFetchingNextPage ? "Loading…" : "Load more"}
                loading={activeQuery.isFetchingNextPage}
                intent="ordinary"
                onPress={() => void activeQuery.fetchNextPage()}
              />
            ) : null}
            <BodyText style={[typography.labelMedium]}>
              {successfulAt
                ? `Last synced ${formatDateTime(successfulAt)}`
                : "Not synced yet. Showing saved items."}
            </BodyText>
          </View>
        }
        ListEmptyComponent={
          !activeQuery.isPending && !activeQuery.isError ? (
            <EmptyState
              iconRole="notification"
              action={
                query && filter !== "archived"
                  ? { label: "Search archived", onPress: () => setFilter("archived") }
                  : filtered
                    ? { label: "Clear filters", onPress: clearFilters }
                    : undefined
              }
              title={
                query
                  ? "No matching chats"
                  : filter === "unread"
                    ? "You're caught up"
                    : filter === "follow-up"
                      ? "Nothing to follow up"
                      : filter === "archived"
                        ? "Nothing archived"
                        : view === "chats"
                          ? "No chats yet"
                          : "No activity yet"
              }
              body={
                query
                  ? "Try another name or message."
                  : filter === "follow-up"
                    ? "Hold a chat or comment and flag it to find it here."
                    : filtered || filter !== "all"
                      ? undefined
                      : view === "chats"
                        ? "Chats appear here when the network and account allow messaging."
                        : "Comments, mentions and business reviews appear here."
              }
            />
          ) : null
        }
        renderItem={renderItem}
      />
      {undo && canEdit ? (
        <View
          style={{
            bottom: insets.bottom + spacing.small,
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
          title={
            "counterpart_name" in acting
              ? acting.counterpart_name || acting.counterpart_handle || "Chat"
              : acting.author_name || acting.author_handle || "Activity"
          }
          unread={"counterpart_name" in acting ? acting.unread_count > 0 : !acting.read_at}
          followUp={!!acting.follow_up_at}
          archived={"counterpart_name" in acting ? archivedView : !!acting.archived_at}
          onChange={(change) =>
            updateItem("counterpart_name" in acting ? "chat" : "comment", acting.id, change, true)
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
