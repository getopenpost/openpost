import { useReduceMotion } from "@/components/use-reduce-motion";
import { selectionHaptic } from "@/lib/haptics";
import { InboxSessionBoundary } from "@/components/inbox/session-boundary";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, useWindowDimensions, View } from "react-native";
import { Stack, useLocalSearchParams, router } from "expo-router";
import { useHeaderHeight, useIsFocused } from "expo-router/react-navigation";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  accountFeaturesQueryOptions,
  inboxQueryKeys,
  isReplyWindowClosed,
  messagesQueryOptions,
} from "@openpost/query-catalog";
import { accountLabel } from "@/components/inbox/controls";
import { AccountNotice, XMessagingRecovery } from "@/components/inbox/account-recovery";
import { MessageBubble } from "@/components/inbox/bubble";
import { InboxComposer } from "@/components/inbox/composer";
import { InboxEmpty } from "@/components/inbox/list-states";
import { PlatformIcon } from "@/components/platform-icon";
import { NativeText as Text } from "@/components/native-text";
import { InboxItemActions, type InboxItemChange } from "@/components/inbox/item-actions";
import { BodyText, Button, IconButton, Screen } from "@/components/ui";
import { setArchiveChange } from "@/lib/inbox/undo";
import { useListedConversation } from "@/lib/inbox/queries";
import { canRetryMessage, threadRows, type ThreadRow } from "@/lib/inbox/thread";
import { useMessageRetry } from "@/lib/inbox/use-retry";
import { DelayedQueryPlaceholder, QueryNotice } from "@/components/query-state";
import { useAccounts, useWorkspaceCapabilities, useWorkspaceId } from "@/lib/queries";
import {
  mobileInboxAPI,
  listConversationMessages,
  requestOlderHistory,
  setConversationState,
} from "@/lib/inbox/api";
import { useInboxOnline } from "@/lib/inbox/connection";
import { useChatComposer } from "@/lib/inbox/use-composer";
import { uniqueMessages } from "@/lib/inbox/state";
import { useInboxUpdates } from "@/lib/inbox/lifecycle";
import { platformLabel } from "@/lib/format";
import { useNativeTheme } from "@/theme";

export default function ChatScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const workspaceId = useWorkspaceId() ?? "";
  return (
    <InboxSessionBoundary>
      <ChatContent key={`${workspaceId}:${id}`} workspaceId={workspaceId} conversationId={id} />
    </InboxSessionBoundary>
  );
}
function ChatContent({
  workspaceId,
  conversationId,
}: {
  workspaceId: string;
  conversationId: string;
}) {
  const { spacing } = useNativeTheme().manifest;
  const reduceMotion = useReduceMotion();
  const headerHeight = useHeaderHeight();
  const insets = useSafeAreaInsets();
  const focused = useIsFocused();
  const accounts = useAccounts();
  const canEdit = !!useWorkspaceCapabilities()?.can_edit;
  const queryClient = useQueryClient();
  const history = useInfiniteQuery({
    ...messagesQueryOptions(mobileInboxAPI, workspaceId, conversationId, { limit: 50 }),
    queryFn: ({ pageParam, signal }) =>
      listConversationMessages(workspaceId, conversationId, 50, pageParam, signal),
  });
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);
  const messages = useMemo(() => uniqueMessages(history.data?.pages ?? []), [history.data]);
  const composer = useChatComposer(workspaceId, conversationId, messages);
  const list = useRef<FlatList<ThreadRow>>(null);
  const nearLatest = useRef(true);
  const [atLatest, setAtLatest] = useState(true);
  const [newMessages, setNewMessages] = useState(false);
  const newest = useRef<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | null>(null);
  const [stateBusy, setStateBusy] = useState(false);
  const messagePage = history.data?.pages[0];
  const listed = useListedConversation(workspaceId, conversationId);
  const loadedChat = messagePage?.conversation;
  const chat = loadedChat ?? listed;
  const account = accounts.data?.find((row) => row.id === chat?.social_account_id);
  const features = useQuery(
    accountFeaturesQueryOptions(mobileInboxAPI, workspaceId, chat ? [chat.social_account_id] : []),
  );
  const messaging = features.data?.find(
    (row) => row.social_account_id === chat?.social_account_id && row.feature === "messaging",
  );
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const replyWindowClosed = isReplyWindowClosed(
    messagePage?.reply_window_required,
    chat?.messaging_window_expires_at,
    now,
  );
  const online = useInboxOnline();
  const canCompose =
    canEdit &&
    messaging?.effective_enabled === true &&
    !replyWindowClosed &&
    !!chat &&
    !chat.archived_at;
  const canSend = canCompose && online;
  const liveError = useInboxUpdates("conversation", conversationId);
  const [acting, setActing] = useState(false);
  /** Someone asked to keep this unread, so closing the chat must not read it again. */
  const keepUnread = useRef(false);
  const readInFlight = useRef(false);
  useEffect(() => {
    if (
      !canEdit ||
      !focused ||
      !atLatest ||
      !loadedChat ||
      loadedChat.unread_count === 0 ||
      readInFlight.current ||
      keepUnread.current
    )
      return;
    readInFlight.current = true;
    void setConversationState(workspaceId, conversationId, { read: true }, canEdit)
      .then(() =>
        Promise.all([
          queryClient.invalidateQueries({
            queryKey: inboxQueryKeys.conversationsRoot(workspaceId),
          }),
          queryClient.invalidateQueries({ queryKey: inboxQueryKeys.summary(workspaceId) }),
        ]),
      )
      .catch(() => setActionError("Could not mark this chat read. Reopen it to retry."))
      .finally(() => {
        readInFlight.current = false;
      });
  }, [canEdit, loadedChat, focused, atLatest, workspaceId, conversationId, queryClient]);
  useEffect(() => {
    const latest = messages[0]?.id;
    if (latest && newest.current && latest !== newest.current && !nearLatest.current)
      setNewMessages(true);
    newest.current = latest;
  }, [messages]);
  const focusedNow = useRef(focused);
  useEffect(() => {
    focusedNow.current = focused;
  }, [focused]);
  async function changeState(change: InboxItemChange) {
    if (!canEdit || !chat || stateBusy) return;
    setStateBusy(true);
    setActionError(null);
    const { archived } = change;
    keepUnread.current = change.read === false;
    try {
      await setConversationState(workspaceId, conversationId, change, canEdit);
      if (archived !== undefined)
        setArchiveChange(
          archived ? { workspaceId, kind: "chat", id: conversationId, archived } : null,
        );
      // An archived or unread chat is left for later; the Inbox offers Undo for the first.
      if ((archived || keepUnread.current) && focusedNow.current && router.canGoBack())
        router.back();
      await Promise.all([
        history.refetch(),
        queryClient.invalidateQueries({ queryKey: inboxQueryKeys.conversationsRoot(workspaceId) }),
        queryClient.invalidateQueries({ queryKey: inboxQueryKeys.summary(workspaceId) }),
      ]);
    } catch (error) {
      keepUnread.current = false;
      setActionError(error instanceof Error ? error.message : "Could not update chat");
    } finally {
      setStateBusy(false);
    }
  }
  async function olderHistory() {
    if (!canEdit || historyBusy) return;
    setHistoryBusy(true);
    setHistoryNotice(null);
    try {
      await requestOlderHistory(workspaceId, conversationId);
      setHistoryNotice("Asked the network for older messages. They appear here when it answers.");
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : "Could not load older history");
    } finally {
      setHistoryBusy(false);
    }
  }
  const retry = useMessageRetry({
    conversationId,
    onError: setActionError,
    reload: history.refetch,
    submit: composer.submit,
    workspaceId,
  });
  const rows = useMemo(
    () => threadRows([...[...composer.draft.sends].reverse(), ...messages]),
    [composer.draft.sends, messages],
  );
  const renderItem = useCallback(
    ({ item }: { item: ThreadRow }) => (
      <MessageBubble
        row={item}
        onRetry={canSend && canRetryMessage(item.message) ? retry : undefined}
      />
    ),
    [canSend, retry],
  );
  const headRowKey = rows[0]?.key;
  // Pending sends swap for stored messages and keyboard changes still animate
  // the container around those swaps; MVCP alone can leave the newest row
  // below the fold. Whoever is already viewing the latest row should keep it
  // pinned across every head-row identity change.
  useEffect(() => {
    if (nearLatest.current) list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [headRowKey]);
  const messagingOff =
    !replyWindowClosed && !chat?.archived_at && messaging?.effective_enabled === false;
  const blocked = replyWindowClosed
    ? "The network’s reply window has closed."
    : chat?.archived_at
      ? "Reopen this chat to reply."
      : messaging && !messaging.effective_enabled
        ? messaging.unavailable_reason || "Messaging is disabled for this receiving account."
        : !canEdit
          ? "You can read this chat. Your Workspace role cannot send replies."
          : features.isError
            ? "Could not check messaging permission. Try again before sending."
            : undefined;
  async function send() {
    nearLatest.current = true;
    list.current?.scrollToOffset({ offset: 0, animated: false });
    if (await composer.submit()) void selectionHaptic();
  }
  return (
    <Screen safeTop={false}>
      <Stack.Screen
        options={{
          headerShown: true,
          title: chat?.counterpart_name || chat?.counterpart_handle || "Chat",
          headerTitleAlign: "center",
          headerTitle: chat
            ? () => (
                <ChatTitle
                  name={chat.counterpart_name || chat.counterpart_handle || "Chat"}
                  handle={chat.counterpart_name ? chat.counterpart_handle : ""}
                  account={account?.alias || account?.account_username || "connected account"}
                  platform={chat.platform}
                />
              )
            : undefined,
          headerRight:
            chat && canEdit
              ? () => (
                  <IconButton
                    label="More actions"
                    role="more"
                    disabled={stateBusy}
                    onPress={() => setActing(true)}
                  />
                )
              : undefined,
          headerLeft: router.canGoBack()
            ? undefined
            : () => (
                <Button
                  title="Inbox"
                  intent="quiet"
                  onPress={() => router.replace("/(tabs)/inbox")}
                />
              ),
        }}
      />
      {chat && acting ? (
        <InboxItemActions
          title={chat.counterpart_name || chat.counterpart_handle || "Chat"}
          unread={false}
          followUp={!!chat.follow_up_at}
          archived={!!chat.archived_at}
          onChange={(change) => void changeState(change)}
          onDismiss={() => setActing(false)}
        />
      ) : null}
      <KeyboardAvoidingView
        behavior="padding"
        style={{ flex: 1 }}
        // The composer already clears the home indicator, which the keyboard covers.
        keyboardVerticalOffset={headerHeight - insets.bottom + spacing.small}
      >
        <View style={{ paddingHorizontal: spacing.large }}>
          <DelayedQueryPlaceholder pending={history.isPending} shape="detail" />
        </View>
        {history.isError ? (
          <QueryNotice
            message={
              history.error instanceof Error ? history.error.message : "Could not load Inbox"
            }
            retry={() => void history.refetch()}
          />
        ) : null}
        {liveError ? (
          <BodyText accessibilityLiveRegion="polite" style={{ paddingHorizontal: spacing.large }}>
            Reconnecting… Your messages remain here.
          </BodyText>
        ) : null}
        {actionError ? (
          <QueryNotice
            message={actionError}
            retry={() => {
              setActionError(null);
              void history.refetch();
            }}
          />
        ) : null}
        <FlatList<ThreadRow>
          ref={list}
          inverted
          data={rows}
          maintainVisibleContentPosition={{ minIndexForVisible: 0, autoscrollToTopThreshold: 80 }}
          onScroll={({ nativeEvent }) => {
            nearLatest.current = nativeEvent.contentOffset.y < 80;
            setAtLatest(nearLatest.current);
            if (nearLatest.current) setNewMessages(false);
          }}
          scrollEventThrottle={100}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{
            paddingHorizontal: spacing.large,
            paddingVertical: 12,
            flexGrow: 1,
          }}
          onEndReached={() => {
            if (history.hasNextPage && !history.isFetchingNextPage) void history.fetchNextPage();
          }}
          onEndReachedThreshold={0.3}
          ListFooterComponent={
            <View style={{ gap: 8 }}>
              {history.hasNextPage ? (
                <Button
                  title="Load older messages"
                  intent="ordinary"
                  loading={history.isFetchingNextPage}
                  onPress={() => void history.fetchNextPage()}
                />
              ) : canEdit && history.data?.pages.some((page) => page.history_available) ? (
                <Button
                  title="Load older messages"
                  intent="ordinary"
                  loading={historyBusy}
                  onPress={() => void olderHistory()}
                />
              ) : null}
              {historyNotice ? <BodyText>{historyNotice}</BodyText> : null}
            </View>
          }
          ListEmptyComponent={
            !history.isPending && !history.isError ? (
              <View style={{ transform: [{ scaleY: -1 }] }}>
                <InboxEmpty icon="chat" tone="blue" title="No messages yet" />
              </View>
            ) : null
          }
          renderItem={renderItem}
        />
        {newMessages ? (
          <Button
            title="New messages ↓"
            intent="ordinary"
            onPress={() => {
              list.current?.scrollToOffset({
                offset: 0,
                animated: !reduceMotion,
              });
              setNewMessages(false);
            }}
            style={{ alignSelf: "center", margin: 8 }}
          />
        ) : null}
        <InboxComposer
          accessibilityLabel="Message"
          placeholder={blocked ? "Reply unavailable" : "Message"}
          value={composer.draft.text}
          onChangeText={composer.setText}
          editable={canCompose && composer.ready && !composer.admissionBusy}
          maxLength={10000}
          action={
            replyWindowClosed || (blocked && !composer.draft.text)
              ? null
              : {
                  label: "Send",
                  icon: "send",
                  disabled:
                    !canSend ||
                    !composer.ready ||
                    composer.admissionBusy ||
                    !composer.draft.text.trim(),
                  onPress: () => void send(),
                }
          }
        >
          {chat?.platform === "x" && blocked ? (
            <XMessagingRecovery accountId={chat.social_account_id} workspaceId={workspaceId} />
          ) : null}
          {chat && messagingOff && chat.platform !== "x" ? (
            <AccountNotice
              accountId={chat.social_account_id}
              workspaceId={workspaceId}
              title={`Replies are off for ${account ? accountLabel(account) : "this account"}`}
              message={messaging?.unavailable_reason || "Turn on messaging in its settings."}
            />
          ) : blocked ? (
            <BodyText>{blocked}</BodyText>
          ) : null}
          {!online && !replyWindowClosed ? (
            <BodyText>You’re offline. Your draft is saved.</BodyText>
          ) : null}
          {composer.error ? <BodyText accessibilityRole="alert">{composer.error}</BodyText> : null}
        </InboxComposer>
      </KeyboardAvoidingView>
    </Screen>
  );
}
/** Who this is and which of our accounts they wrote to, in the space of a title. */
function ChatTitle({
  name,
  handle,
  account,
  platform,
}: {
  name: string;
  handle: string;
  account: string;
  platform: string;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const { width } = useWindowDimensions();
  const detail = `${handle && handle !== name ? `${handle} · ` : ""}via ${account}`;
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={`${name}, ${detail}, ${platformLabel(platform)}`}
      style={{ alignItems: "center", maxWidth: width - 200 }}
    >
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.3}
        style={[typography.titleMedium, { color: colors.onSurface, fontSize: 16, lineHeight: 20 }]}
      >
        {name}
      </Text>
      <View style={{ alignItems: "center", flexDirection: "row", gap: spacing.extraSmall }}>
        <PlatformIcon platform={platform} size={12} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.3}
          style={[typography.labelMedium, { color: colors.onSurfaceVariant, flexShrink: 1 }]}
        >
          {detail}
        </Text>
      </View>
    </View>
  );
}
