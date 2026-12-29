import { PressableSurface } from "@/components/pressable-row";
import { InboxSessionBoundary } from "@/components/inbox/session-boundary";
import { useEffect, useState } from "react";
import { router } from "expo-router";
import { FlatList, RefreshControl, View } from "react-native";
import Swipeable from "react-native-gesture-handler/ReanimatedSwipeable";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  conversationsQueryOptions,
  engagementQueryOptions,
  inboxQueryKeys,
} from "@openpost/query-catalog";
import { Screen, BodyText, Button, ContentTitle, EmptyState, TextField } from "@/components/ui";
import { XMessagingRecovery } from "@/components/inbox/account-recovery";
import { WorkspaceHeader } from "@/components/workspace-header";
import { AccountAvatar } from "@/components/account-avatar";
import { Segments } from "@/components/segments";
import { InboxStatusTabs, AccountFilter, InboxDivider } from "@/components/inbox/controls";
import { useRememberedView } from "@/lib/use-remembered-view";
import { DelayedQueryPlaceholder, QueryNotice } from "@/components/query-state";
import { NativeText as Text } from "@/components/native-text";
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
import { formatDateTime, relativeTime, platformLabel } from "@/lib/format";
import { useNativeTheme } from "@/theme";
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
  const accounts = useAccounts();
  const canEdit = !!useWorkspaceCapabilities()?.can_edit;
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<"all" | "unread" | "archived">("all");
  const [accountId, setAccountId] = useState("");
  const [kind, setKind] = useState<"" | "comment" | "mention" | "review">("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [bulkReading, setBulkReading] = useState(false);
  const [bulkNotice, setBulkNotice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [undo, setUndo] = useState<{
    kind: "chat" | "comment";
    id: string;
    archived: boolean;
  } | null>(null);
  const [archiving, setArchiving] = useState<string | null>(null);
  const { select: selectRememberedView, value: view } = useRememberedView({
    allowedValues: INBOX_VIEWS,
    key: `inbox-view-${workspaceId}`,
    onPersistError: () => setError("Could not remember Inbox view."),
  });
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const liveError = useInboxUpdates(view);
  const filters = {
    accountId,
    archived: filter === "archived",
    unreadOnly: filter === "unread",
    search: query,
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
  const chatItems = [
    ...new Map(
      chats.data?.pages.flatMap((page) => page.items ?? []).map((row) => [row.id, row]) ?? [],
    ).values(),
  ];
  const commentItems = [
    ...new Map(
      comments.data?.pages.flatMap((page) => page.items ?? []).map((row) => [row.id, row]) ?? [],
    ).values(),
  ];
  const syncStates =
    view === "chats" ? chats.data?.pages[0]?.sync_states : comments.data?.pages[0]?.sync_states;
  const syncIssue = syncStates?.find(
    (state) => state.error_message || state.status === "failed" || state.status === "unavailable",
  );
  const successfulAt = lastSuccessfulSync(syncStates, accountId);
  const refresh = useInboxRefresh({
    workspaceId,
    view,
    viewKey: `${view}:${filter}:${accountId}:${kind}`,
    canEdit,
    previousSuccess: successfulAt,
    reloadStored: async () => {
      const loaded = await activeQuery.refetch();
      return lastSuccessfulSync(loaded.data?.pages[0]?.sync_states, accountId);
    },
  });
  async function updateArchive(
    kind: "chat" | "comment",
    id: string,
    archived: boolean,
    previous: boolean | null,
  ) {
    if (!canEdit || archiving) return;
    const identity = captureApiRequestIdentity();
    setArchiving(id);
    setError(null);
    try {
      if (kind === "chat") await setConversationState(workspaceId, id, { archived }, canEdit);
      else await setCommentState(workspaceId, id, { archived }, canEdit);
      if (!apiRequestIdentityIsCurrent(identity)) return;
      setUndo(previous === null ? null : { kind, id, archived: previous });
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
    } finally {
      if (apiRequestIdentityIsCurrent(identity)) setArchiving(null);
    }
  }
  async function markAllRead() {
    if (!canEdit || bulkReading || !workspaceId) return;
    const identity = captureApiRequestIdentity();
    setBulkReading(true);
    setError(null);
    setBulkNotice("");
    try {
      const result = await markMatchingCommentsRead(
        workspaceId,
        accountId,
        filter === "archived",
        kind || undefined,
      );
      if (!apiRequestIdentityIsCurrent(identity)) return;
      await queryClient.invalidateQueries({ queryKey: inboxQueryKeys.engagementRoot(workspaceId) });
      if (apiRequestIdentityIsCurrent(identity))
        setBulkNotice(`Marked ${result.updated_count} as read for everyone in this Workspace.`);
    } catch (cause) {
      if (apiRequestIdentityIsCurrent(identity))
        setError(cause instanceof Error ? cause.message : "Could not mark comments read");
    } finally {
      if (apiRequestIdentityIsCurrent(identity)) setBulkReading(false);
    }
  }
  function accountName(id: string) {
    const account = accounts.data?.find((account) => account.id === id);
    return account?.alias || account?.account_username || "Connected account";
  }
  function openChat(chat: Conversation) {
    router.push({ pathname: "/inbox/[id]", params: { id: chat.id } });
  }
  function openComment(comment: Comment) {
    router.push({ pathname: "/inbox/comment/[id]", params: { id: comment.id } });
  }
  const header = (
    <View
      style={{ gap: spacing.small, paddingHorizontal: spacing.large, paddingBottom: spacing.small }}
    >
      <Segments
        values={[
          { value: "chats", label: "Chats" },
          { value: "comments", label: "Activity" },
        ]}
        selected={view}
        onSelect={(value) => {
          selectRememberedView(value);
          setSearch("");
        }}
      />
      {view === "chats" ? (
        <TextField
          accessibilityLabel="Search all chats"
          placeholder="Search people and messages"
          value={search}
          onChangeText={setSearch}
          autoCapitalize="none"
          returnKeyType="search"
          clearButtonMode="while-editing"
        />
      ) : null}
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: spacing.small,
        }}
      >
        <InboxStatusTabs
          values={[
            { value: "all", label: "All" },
            { value: "unread", label: "Unread" },
            { value: "archived", label: "Archived" },
          ]}
          selected={filter}
          onSelect={setFilter}
        />
        <AccountFilter accounts={accounts.data ?? []} value={accountId} onChange={setAccountId} />
      </View>
      {view === "comments" ? (
        <InboxStatusTabs
          values={[
            { value: "", label: "All activity" },
            { value: "comment", label: "Comments" },
            { value: "mention", label: "Mentions" },
            { value: "review", label: "Reviews" },
          ]}
          selected={kind}
          onSelect={setKind}
        />
      ) : null}
      {accounts.data?.some((account) => account.id === accountId && account.platform === "x") ? (
        <XMessagingRecovery accountId={accountId} workspaceId={workspaceId} />
      ) : null}
      {view === "comments" && canEdit ? (
        <View style={{ gap: 8 }}>
          <Button
            title="Mark all matching as read"
            intent="ordinary"
            loading={bulkReading}
            onPress={() => void markAllRead()}
          />
          <BodyText accessibilityLiveRegion="polite">
            {bulkNotice || "This marks items as read for everyone in this Workspace."}
          </BodyText>
        </View>
      ) : null}
      {undo && canEdit ? (
        <View
          accessibilityLiveRegion="polite"
          style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
        >
          <BodyText style={{ flex: 1 }}>
            {undo.kind === "chat" ? "Chat" : "Comment"} {undo.archived ? "reopened" : "archived"}
          </BodyText>
          <Button
            title="Undo"
            intent="ordinary"
            onPress={() => void updateArchive(undo.kind, undo.id, undo.archived, null)}
            disabled={!!archiving}
          />
        </View>
      ) : null}
      {refresh.notice ? (
        <BodyText accessibilityLiveRegion="polite">{refresh.notice}</BodyText>
      ) : null}
      {error ? <QueryNotice message={error} /> : null}
      {syncIssue ? (
        <QueryNotice
          message={
            syncIssue.error_message ||
            `${platformLabel(syncIssue.platform)} needs attention. Check account settings.`
          }
        />
      ) : null}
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
      <FlatList<Conversation | Comment>
        key={view}
        data={view === "chats" ? chatItems : commentItems}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={header}
        ItemSeparatorComponent={InboxDivider}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: 16 }}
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
                ? `Last synced ${formatDateTime(successfulAt)}. Network updates may arrive later.`
                : "No sync recorded yet. Showing saved items."}
            </BodyText>
          </View>
        }
        ListEmptyComponent={
          !activeQuery.isPending && !activeQuery.isError ? (
            <EmptyState
              iconRole="notification"
              title={
                query
                  ? "No matching chats"
                  : filter === "unread"
                    ? "You're caught up"
                    : filter === "archived"
                      ? "Nothing archived"
                      : view === "chats"
                        ? "No chats yet"
                        : "No activity yet"
              }
              body={
                query
                  ? "Try another name or message."
                  : accountId || filter !== "all" || (view === "comments" && kind)
                    ? "Try a different filter."
                    : view === "chats"
                      ? "Chats appear here when the network and account allow messaging."
                      : "Comments, mentions and business reviews appear here."
              }
            />
          ) : null
        }
        renderItem={({ item }) => {
          const chat = "counterpart_name" in item;
          const name = chat
            ? item.counterpart_name || item.counterpart_handle || "Conversation"
            : activityAuthor(item);
          const time = relativeTime(
            chat ? item.last_message_at : item.remote_created_at || item.created_at,
          );
          const account = accountName(item.social_account_id);
          const context = chat ? account : activityContext(item);
          const body = chat
            ? item.last_message_preview || "No messages"
            : item.body || (item.kind === "review" ? "Rating without written feedback" : "");
          const unread = chat ? item.unread_count > 0 : !item.read_at;
          const archived = chat ? filter === "archived" : !!item.archived_at;
          const actionLabel = archived ? "Reopen" : "Archive";
          const toggleArchive = () =>
            void updateArchive(chat ? "chat" : "comment", item.id, !archived, !!item.archived_at);
          return (
            <SwipeableRow enabled={canEdit} actionLabel={actionLabel} onAction={toggleArchive}>
              <PressableSurface
                accessibilityRole="button"
                accessibilityLabel={[
                  name,
                  unread && (chat ? `${item.unread_count} unread` : "unread"),
                  time,
                  platformLabel(item.platform),
                  `received by ${account}`,
                  body,
                  !chat && context,
                ]
                  .filter(Boolean)
                  .join(", ")}
                accessibilityActions={
                  canEdit ? [{ name: "archive", label: actionLabel }] : undefined
                }
                onAccessibilityAction={({ nativeEvent }) => {
                  if (nativeEvent.actionName === "archive") toggleArchive();
                }}
                onPress={() => (chat ? openChat(item) : openComment(item))}
                style={{
                  flexDirection: "row",
                  gap: spacing.medium,
                  paddingHorizontal: spacing.large,
                  paddingVertical: spacing.medium,
                }}
              >
                <AccountAvatar
                  name={name}
                  platform={item.platform}
                  avatarUrl={chat ? item.counterpart_avatar_url : item.author_avatar_url}
                  size={44}
                />
                <View style={{ flex: 1, gap: spacing.extraSmall }}>
                  <View
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      flexWrap: "wrap",
                      columnGap: spacing.small,
                    }}
                  >
                    <ContentTitle
                      numberOfLines={2}
                      style={{ flexGrow: 1, flexShrink: 1, flexBasis: 112 }}
                    >
                      {name}
                    </ContentTitle>
                    {unread ? <UnreadBadge count={chat ? item.unread_count : undefined} /> : null}
                    <BodyText style={typography.labelMedium}>{time}</BodyText>
                  </View>
                  {body ? (
                    <BodyText numberOfLines={2} style={unread ? { color: colors.onSurface } : null}>
                      {body}
                    </BodyText>
                  ) : null}
                  <BodyText numberOfLines={1}>{context}</BodyText>
                </View>
              </PressableSurface>
            </SwipeableRow>
          );
        }}
      />
    </Screen>
  );
}

function UnreadBadge({ count }: { count?: number }) {
  const { colors, shape, typography } = useNativeTheme().manifest;
  if (count === undefined) {
    return (
      <View
        style={{ backgroundColor: colors.primary, borderRadius: shape.full, height: 8, width: 8 }}
      />
    );
  }
  return (
    <View
      style={{
        alignItems: "center",
        backgroundColor: colors.primaryContainer,
        borderRadius: shape.full,
        justifyContent: "center",
        minWidth: 20,
        paddingHorizontal: 6,
        paddingVertical: 2,
      }}
    >
      <Text style={[typography.labelMedium, { color: colors.onPrimaryContainer }]}>{count}</Text>
    </View>
  );
}

function SwipeableRow({
  actionLabel,
  children,
  enabled,
  onAction,
}: {
  actionLabel: string;
  children: React.ReactNode;
  enabled: boolean;
  onAction: () => void;
}) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  if (!enabled) return <>{children}</>;
  return (
    <Swipeable
      friction={1.6}
      overshootRight={false}
      rightThreshold={72}
      renderRightActions={() => (
        <View
          style={{
            alignItems: "flex-start",
            backgroundColor: colors.secondaryContainer,
            borderRadius: shape.medium,
            justifyContent: "center",
            paddingHorizontal: spacing.large,
            width: 112,
          }}
        >
          <Text style={[typography.labelLarge, { color: colors.onSecondaryContainer }]}>
            {actionLabel}
          </Text>
        </View>
      )}
      onSwipeableOpen={onAction}
    >
      {children}
    </Swipeable>
  );
}

function activityContext(item: Comment) {
  if (item.kind === "review")
    return `Business review${item.subject?.review?.stars == null ? "" : ` · ${item.subject.review.stars}/5`}`;
  if (item.kind === "mention") return "Incoming mention";
  return `On: ${item.publication_title || item.publication_excerpt || "Public post"}`;
}

function activityAuthor(item: Comment): string {
  return item.subject?.review?.anonymous
    ? "Anonymous reviewer"
    : item.author_name || item.author_handle || "Unknown author";
}
