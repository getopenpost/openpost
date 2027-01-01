import { memo, type ReactNode } from "react";
import { router } from "expo-router";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { AccountAvatar } from "@/components/account-avatar";
import { CardSlice } from "@/components/inbox/card-slice";
import { NativeText as Text } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { SwipeAction } from "@/components/swipe-action";
import { BodyText } from "@/components/ui";
import type { Comment } from "@/lib/inbox/api";
import { itemName } from "@/lib/inbox/item-name";
import { shortTime } from "@/lib/inbox/short-time";
import { isChat, type InboxItem } from "@/lib/inbox/waiting";
import { platformLabel, relativeTime } from "@/lib/format";
import { appearanceLayoutPresentation, cardPresentation, useNativeTheme } from "@/theme";

const AVATAR = 46;
const PADDING = 14;

interface InboxRowProps {
  item: InboxItem;
  account: string;
  showAccount: boolean;
  archived: boolean;
  /** Archive, mark and flag are allowed and nothing is being saved. */
  enabled: boolean;
  /** A reply someone started here and has not sent. */
  draft?: string;
  onActions: (item: InboxItem) => void;
  onArchive: (
    kind: "chat" | "comment",
    id: string,
    archived: boolean,
    previous: boolean | null,
  ) => void;
  prefetch: (conversationId: string) => void;
}

/** One person in a card of many. */
export const InboxRow = memo(function InboxRow({
  first,
  last,
  ...props
}: InboxRowProps & { first: boolean; last: boolean }) {
  return (
    <CardSlice first={first} last={last}>
      <ItemSwipe {...props} radius={0}>
        <ItemSummary {...props} />
      </ItemSwipe>
    </CardSlice>
  );
});

/** The first person who waits: all their words, and the field to answer them. */
export const InboxFocusCard = memo(function InboxFocusCard({
  children,
  ...props
}: InboxRowProps & { children: ReactNode }) {
  const { manifest } = useNativeTheme();
  return (
    <ItemSwipe {...props}>
      <View style={[cardPresentation(manifest), styles.shadow]}>
        <ItemSummary {...props} roomy />
        {children}
      </View>
    </ItemSwipe>
  );
});

function toggleArchive({ archived, item, onArchive }: InboxRowProps) {
  onArchive(isChat(item) ? "chat" : "comment", item.id, !archived, archived);
}

function ItemSwipe({
  children,
  radius,
  ...props
}: InboxRowProps & { children: ReactNode; radius?: 0 }) {
  return (
    <SwipeAction
      enabled={props.enabled}
      label={props.archived ? "Reopen" : "Archive"}
      onAction={() => toggleArchive(props)}
      radius={radius}
    >
      {children}
    </SwipeAction>
  );
}

function ItemSummary({ roomy = false, ...props }: InboxRowProps & { roomy?: boolean }) {
  const { account, archived, draft, enabled, item, onActions, prefetch, showAccount } = props;
  const { manifest } = useNativeTheme();
  const { colors, spacing, typography } = manifest;
  const large = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const chat = isChat(item);
  const name = itemName(item);
  const date = chat ? item.last_message_at : item.remote_created_at || item.created_at;
  const context = chat ? (showAccount ? `To ${account}` : "") : activityContext(item);
  const mine = chat && item.last_message_direction === "outbound";
  const unsent =
    mine && (item.last_message_status === "failed" || item.last_message_status === "ambiguous");
  const lead = draft ? "Draft:" : unsent ? "Not sent:" : mine ? "You:" : "";
  const text = draft ?? itemWords(item);
  const followUp = !!item.follow_up_at;
  const unread = chat ? item.unread_count > 0 : !item.read_at;
  const { fontFamily, fontWeight } = typography.labelLarge;
  return (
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
        enabled
          ? [
              { name: "archive", label: archived ? "Reopen" : "Archive" },
              { name: "actions", label: "More actions" },
            ]
          : undefined
      }
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === "archive") toggleArchive(props);
        else if (nativeEvent.actionName === "actions") onActions(item);
      }}
      onLongPress={enabled ? () => onActions(item) : undefined}
      onPressIn={chat ? () => prefetch(item.id) : undefined}
      onPress={() =>
        router.push({
          pathname: chat ? "/inbox/[id]" : "/inbox/comment/[id]",
          params: { id: item.id },
        })
      }
      style={[
        styles.summary,
        {
          // Opaque, so a swipe never shows its action through the words. The larger card is so itself.
          backgroundColor: roomy ? undefined : cardPresentation(manifest).backgroundColor,
          borderRadius: roomy ? cardPresentation(manifest).borderRadius : 0,
          gap: spacing.medium,
        },
      ]}
    >
      <AccountAvatar
        name={name}
        platform={item.platform}
        avatarUrl={chat ? item.counterpart_avatar_url : item.author_avatar_url}
        size={AVATAR}
      />
      <View style={styles.copy}>
        <View style={large ? undefined : styles.line}>
          <Text
            numberOfLines={large ? 2 : 1}
            style={[typography.labelLarge, !large && styles.name, { color: colors.onSurface }]}
          >
            {name}
          </Text>
          <BodyText style={typography.labelMedium}>
            {followUp ? <Text style={{ color: colors.link }}>Follow-up · </Text> : null}
            {shortTime(date)}
          </BodyText>
        </View>
        <View style={styles.line}>
          <BodyText
            numberOfLines={roomy ? 6 : large ? 3 : 1}
            style={[
              styles.words,
              unread && { color: colors.onSurface },
              unread && !roomy && { fontFamily, fontWeight },
            ]}
          >
            {lead ? (
              <Text
                style={{ color: draft ? colors.link : unsent ? colors.error : undefined }}
              >{`${lead} `}</Text>
            ) : null}
            {text}
          </BodyText>
          {unread ? <View style={[styles.dot, { backgroundColor: colors.primary }]} /> : null}
        </View>
        {context ? (
          <BodyText numberOfLines={large ? 2 : 1} style={typography.labelMedium}>
            {context}
          </BodyText>
        ) : null}
      </View>
    </PressableSurface>
  );
}

function itemWords(item: InboxItem): string {
  if (isChat(item))
    return (
      item.last_message_preview || (item.last_message_direction ? "An attachment" : "No messages")
    );
  return item.body || (item.kind === "review" ? "Rating without written feedback" : "");
}

function activityContext(item: Comment) {
  if (item.kind === "review")
    return `Review${item.subject?.review?.stars == null ? "" : ` · ${item.subject.review.stars}/5`}`;
  if (item.kind === "mention") return "Mentioned you";
  const post = item.publication_title || item.publication_excerpt;
  return post ? `On: ${post}` : "On a public post";
}

const styles = StyleSheet.create({
  copy: { flex: 1, gap: 2, minWidth: 0 },
  dot: { borderRadius: 4, height: 8, marginTop: 8, width: 8 },
  line: { alignItems: "flex-start", columnGap: 10, flexDirection: "row" },
  name: { flexGrow: 1, flexShrink: 1 },
  shadow: { shadowOffset: { height: 4, width: 0 } },
  summary: {
    alignItems: "flex-start",
    flexDirection: "row",
    justifyContent: "flex-start",
    padding: PADDING,
  },
  words: { flex: 1 },
});
