import { memo } from "react";
import { router } from "expo-router";
import { useWindowDimensions, View } from "react-native";
import { AccountAvatar } from "@/components/account-avatar";
import { NativeText as Text } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { SwipeAction } from "@/components/swipe-action";
import { BodyText, ContentTitle } from "@/components/ui";
import type { Comment, Conversation } from "@/lib/inbox/api";
import { shortTime } from "@/lib/inbox/short-time";
import { platformLabel, relativeTime } from "@/lib/format";
import { useNativeTheme } from "@/theme";

export const InboxRow = memo(function InboxRow({
  item,
  account,
  showAccount,
  archived,
  archiveEnabled,
  draft,
  onArchive,
  onActions,
  prefetch,
}: {
  item: Conversation | Comment;
  account: string;
  showAccount: boolean;
  archived: boolean;
  archiveEnabled: boolean;
  /** A reply someone started in this chat and has not sent. */
  draft?: string;
  onActions: (item: Conversation | Comment) => void;
  onArchive: (
    kind: "chat" | "comment",
    id: string,
    archived: boolean,
    previous: boolean | null,
  ) => void;
  prefetch: (conversationId: string) => void;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const large = useWindowDimensions().fontScale > 1.35;
  const chat = "counterpart_name" in item;
  const name = chat
    ? item.counterpart_name || item.counterpart_handle || "Conversation"
    : activityAuthor(item);
  const date = chat ? item.last_message_at : item.remote_created_at || item.created_at;
  const context = chat ? (showAccount ? `to ${account}` : "") : activityContext(item);
  const body = chat
    ? item.last_message_preview || "No messages"
    : item.body || (item.kind === "review" ? "Rating without written feedback" : "");
  const mine = chat && item.last_message_direction === "outbound";
  const unsent =
    mine && (item.last_message_status === "failed" || item.last_message_status === "ambiguous");
  const lead = draft ? "Draft:" : unsent ? "Not sent:" : mine ? "You:" : "";
  const text = draft ?? body;
  const followUp = !!item.follow_up_at;
  const unread = chat ? item.unread_count > 0 : !item.read_at;
  const actionLabel = archived ? "Reopen" : "Archive";
  const toggleArchive = () => onArchive(chat ? "chat" : "comment", item.id, !archived, archived);
  return (
    <SwipeAction enabled={archiveEnabled} label={actionLabel} onAction={toggleArchive}>
      <PressableSurface
        accessibilityLabel={[
          name,
          unread && (chat ? `${item.unread_count} unread` : "unread"),
          followUp && "follow-up",
          relativeTime(date),
          platformLabel(item.platform),
          `received by ${account}`,
          [lead, text].filter(Boolean).join(" "),
          !chat && context,
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityActions={
          archiveEnabled
            ? [
                { name: "archive", label: actionLabel },
                { name: "actions", label: "More actions" },
              ]
            : undefined
        }
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === "archive") toggleArchive();
          else if (nativeEvent.actionName === "actions") onActions(item);
        }}
        onLongPress={archiveEnabled ? () => onActions(item) : undefined}
        onPressIn={chat ? () => prefetch(item.id) : undefined}
        onPress={() =>
          router.push({
            pathname: chat ? "/inbox/[id]" : "/inbox/comment/[id]",
            params: { id: item.id },
          })
        }
        style={{
          alignItems: "flex-start",
          flexDirection: "row",
          gap: spacing.medium,
          justifyContent: "flex-start",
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
        <View style={{ flex: 1, gap: 2 }}>
          <View
            style={{
              alignItems: "center",
              columnGap: spacing.small,
              flexDirection: "row",
              flexWrap: large ? "wrap" : "nowrap",
            }}
          >
            <ContentTitle
              accessibilityRole="text"
              numberOfLines={large ? 2 : 1}
              style={{ flexGrow: 1, flexShrink: 1 }}
            >
              {name}
            </ContentTitle>
            <BodyText style={typography.labelMedium}>
              {followUp ? <Text style={{ color: colors.primary }}>Follow-up · </Text> : null}
              {shortTime(date)}
            </BodyText>
          </View>
          <View style={{ alignItems: "flex-start", flexDirection: "row", gap: spacing.small }}>
            <BodyText
              numberOfLines={2}
              style={{ flex: 1, ...(unread && { color: colors.onSurface }) }}
            >
              {lead ? (
                <Text
                  style={{
                    color: unsent && !draft ? colors.error : draft ? colors.primary : undefined,
                  }}
                >
                  {lead}{" "}
                </Text>
              ) : null}
              {text}
            </BodyText>
            {unread ? <UnreadBadge count={chat ? item.unread_count : undefined} /> : null}
          </View>
          {context ? (
            <BodyText numberOfLines={1} style={typography.labelMedium}>
              {context}
            </BodyText>
          ) : null}
        </View>
      </PressableSurface>
    </SwipeAction>
  );
});

function UnreadBadge({ count }: { count?: number }) {
  const { colors, shape, typography } = useNativeTheme().manifest;
  if (count === undefined)
    return (
      <View
        style={{
          backgroundColor: colors.primary,
          borderRadius: shape.full,
          height: 8,
          marginTop: 7,
          width: 8,
        }}
      />
    );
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

function activityContext(item: Comment) {
  if (item.kind === "review")
    return `Review${item.subject?.review?.stars == null ? "" : ` · ${item.subject.review.stars}/5`}`;
  if (item.kind === "mention") return "Mentioned you";
  const post = item.publication_title || item.publication_excerpt;
  return post ? `On: ${post}` : "On a public post";
}

function activityAuthor(item: Comment): string {
  return item.subject?.review?.anonymous
    ? "Anonymous reviewer"
    : item.author_name || item.author_handle || "Unknown author";
}
