import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, View, type TextInput } from "react-native";
import { router } from "expo-router";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  accountFeaturesQueryOptions,
  inboxQueryKeys,
  messagesQueryOptions,
} from "@openpost/query-catalog";
import { ReplyField } from "@/components/inbox/reply-field";
import { BodyText, Button } from "@/components/ui";
import { selectionHaptic } from "@/lib/haptics";
import { mobileInboxAPI, type Comment, type Conversation } from "@/lib/inbox/api";
import { useInboxOnline } from "@/lib/inbox/connection";
import { itemName } from "@/lib/inbox/item-name";
import { uniqueMessages } from "@/lib/inbox/state";
import {
  canRetryMessage,
  deliveryError,
  deliveryFailed,
  deliverySettled,
  deliveryStatus,
  isOwnMessage,
} from "@/lib/inbox/thread";
import { useChatComposer } from "@/lib/inbox/use-composer";
import { usePublicReply } from "@/lib/inbox/use-public-reply";
import { useMessageRetry } from "@/lib/inbox/use-retry";
import { useNativeTheme } from "@/theme";

const LONGEST_NAME = 18;

interface FocusReplyProps {
  /** Off while another screen is on top, which may be writing the same draft. */
  active: boolean;
  /** Keeps this card in place while it is being answered, and lets it go afterwards. */
  onHold: (id: string, held: boolean) => void;
  workspaceId: string;
}

/** Answers a chat from the list, with the same draft and the same send as its own screen. */
export function ChatFocusReply({
  active,
  chat,
  onAnswered,
  onHold,
  workspaceId,
}: FocusReplyProps & { chat: Conversation; onAnswered: (id: string) => void }) {
  const online = useInboxOnline();
  const history = useInfiniteQuery(
    messagesQueryOptions(mobileInboxAPI, workspaceId, chat.id, { limit: 50 }),
  );
  const messages = useMemo(() => uniqueMessages(history.data?.pages ?? []), [history.data]);
  const composer = useChatComposer(workspaceId, chat.id, messages, active);
  const features = useQuery(
    accountFeaturesQueryOptions(mobileInboxAPI, workspaceId, [chat.social_account_id]),
  );
  const messaging = features.data?.find(({ feature }) => feature === "messaging");
  const [focused, setFocused] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const retry = useMessageRetry({
    conversationId: chat.id,
    onError: setRetryError,
    reload: history.refetch,
    submit: composer.submit,
    workspaceId,
  });
  const { sends, text } = composer.draft;
  const latest = sends.at(-1) ?? messages[0];
  const own = latest && isOwnMessage(latest) ? latest : undefined;
  const settled = !own || deliverySettled(own);
  useHold(chat.id, focused || !!text || !settled, onHold);

  if (messaging && !messaging.effective_enabled)
    return (
      <Notes>
        <BodyText>{messaging.unavailable_reason || "Replies are off for this account."}</BodyText>
      </Notes>
    );
  const failed = !!own && deliveryFailed(own);
  const problem = composer.error ?? retryError ?? (failed ? deliveryError(own) : undefined);
  return (
    <Notes>
      {own && (failed || !settled || focused) ? (
        <Status
          action={
            failed && online && canRetryMessage(own)
              ? { label: "Try again", onPress: () => void retry(own) }
              : undefined
          }
          failed={failed}
        >
          {/* The line above already says that a stored message was not sent. */}
          {failed && problem && !("operationId" in own)
            ? problem
            : [deliveryStatus(own), problem].filter(Boolean).join(". ")}
        </Status>
      ) : problem ? (
        <Status failed>{problem}</Status>
      ) : null}
      {online ? null : <BodyText>You’re offline. Your draft is saved.</BodyText>}
      <FocusField
        disabled={
          !online ||
          !composer.ready ||
          composer.admissionBusy ||
          messaging?.effective_enabled !== true
        }
        editable={composer.ready && !composer.admissionBusy}
        name={itemName(chat)}
        onChangeText={composer.setText}
        onFocusChange={setFocused}
        onSend={() =>
          void composer.submit().then((sent) => {
            if (!sent) return;
            void selectionHaptic();
            onAnswered(chat.id);
          })
        }
        sending={composer.admissionBusy}
        value={text}
      />
    </Notes>
  );
}

/** Answers a comment or mention from the list. Anything unclear is settled on its own screen. */
export function CommentFocusReply({
  active,
  comment,
  onHold,
  workspaceId,
}: FocusReplyProps & { comment: Comment }) {
  const online = useInboxOnline();
  const queryClient = useQueryClient();
  const reply = usePublicReply(workspaceId, comment.id, comment.can_reply, active);
  const [focused, setFocused] = useState(false);
  const { operation, receipt } = reply;
  const state = operation?.state;
  const unsent = state === "ambiguous" && !operation?.jobId;
  const unclear = state === "failed" || receipt.needsCheck || !!receipt.error;
  useHold(comment.id, focused || !!reply.text || (!!state && state !== "confirmed"), onHold);
  useEffect(() => {
    if (state !== "confirmed") return;
    AccessibilityInfo.announceForAccessibility("Reply published");
    void queryClient.invalidateQueries({ queryKey: inboxQueryKeys.engagementRoot(workspaceId) });
    void queryClient.invalidateQueries({ queryKey: inboxQueryKeys.summary(workspaceId) });
  }, [queryClient, state, workspaceId]);
  const open = () => router.push({ pathname: "/inbox/comment/[id]", params: { id: comment.id } });
  return (
    <Notes>
      {unclear ? (
        <Status action={{ label: "Open", onPress: open }} failed>
          Could not confirm this reply
        </Status>
      ) : unsent ? (
        <Status failed>
          {reply.error ?? "Could not confirm this reply. Retry sends it once."}
        </Status>
      ) : reply.error ? (
        <Status failed>{reply.error}</Status>
      ) : state === "confirmed" ? (
        <Status>Reply published</Status>
      ) : state ? (
        <Status>Sending…</Status>
      ) : null}
      {online ? null : <BodyText>You’re offline. Your draft is saved.</BodyText>}
      {unclear ? null : (
        <FocusField
          disabled={!online || !reply.ready || !!operation?.jobId}
          editable={reply.ready && (!operation || state === "confirmed")}
          name={itemName(comment)}
          onChangeText={reply.setText}
          onFocusChange={setFocused}
          onSend={() =>
            void reply.submit().then((sent) => {
              if (sent) void selectionHaptic();
            })
          }
          publicly
          retry={unsent}
          sending={state === "sending" || state === "queued"}
          value={reply.text}
        />
      )}
    </Notes>
  );
}

function useHold(id: string, held: boolean, onHold: FocusReplyProps["onHold"]) {
  useEffect(() => onHold(id, held), [held, id, onHold]);
}

function Notes({ children }: { children: ReactNode }) {
  const { spacing } = useNativeTheme().manifest;
  return <View style={{ gap: spacing.small, padding: 14, paddingTop: 0 }}>{children}</View>;
}

function Status({
  action,
  children,
  failed = false,
}: {
  action?: { label: string; onPress: () => void };
  children: ReactNode;
  failed?: boolean;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  return (
    <View
      style={{
        alignItems: "center",
        columnGap: spacing.small,
        flexDirection: "row",
        flexWrap: "wrap",
      }}
    >
      <BodyText
        accessibilityLiveRegion="polite"
        accessibilityRole={failed ? "alert" : undefined}
        style={[
          typography.labelMedium,
          { flexBasis: 140, flexGrow: 1, flexShrink: 1 },
          failed && { color: colors.error },
        ]}
      >
        {children}
      </BodyText>
      {action ? <Button title={action.label} intent="ordinary" onPress={action.onPress} /> : null}
    </View>
  );
}

function FocusField({
  disabled,
  editable,
  name,
  onChangeText,
  onFocusChange,
  onSend,
  publicly = false,
  retry = false,
  sending,
  value,
}: {
  disabled: boolean;
  editable: boolean;
  name: string;
  onChangeText: (text: string) => void;
  onFocusChange: (focused: boolean) => void;
  onSend: () => void;
  publicly?: boolean;
  retry?: boolean;
  sending: boolean;
  value: string;
}) {
  const input = useRef<TextInput>(null);
  const empty = !value.trim();
  const label = publicly ? `Reply publicly to ${name}` : `Reply to ${name}`;
  return (
    <ReplyField
      accessibilityLabel={label}
      // The field is one line until it has words, so a long name must not wrap in it.
      placeholder={name.length > LONGEST_NAME ? "Write a reply" : `Reply to ${name}`}
      editable={editable}
      inputRef={input}
      maxLength={10000}
      onBlur={() => onFocusChange(false)}
      onChangeText={onChangeText}
      onFocus={() => onFocusChange(true)}
      value={value}
      action={
        empty && !sending
          ? // With nothing to send yet, the button starts the reply.
            {
              label: "Write",
              accessibilityLabel: `Write to ${name}`,
              icon: "send",
              onPress: () => input.current?.focus(),
            }
          : {
              label: retry ? "Retry" : "Send",
              accessibilityLabel: retry ? "Retry this reply safely" : "Send",
              disabled,
              icon: retry ? "retry" : "send",
              loading: sending,
              onPress: onSend,
            }
      }
    />
  );
}
