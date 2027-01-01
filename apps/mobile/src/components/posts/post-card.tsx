import { memo, type ReactNode } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { Figure } from "@/components/figure";
import { MediaImage } from "@/components/media-image";
import { NativeText } from "@/components/native-text";
import { NetworkMarks } from "@/components/network-marks";
import { PostStatus } from "@/components/posts/post-status";
import { PressableSurface } from "@/components/pressable-row";
import { BodyText } from "@/components/ui";
import { formatTime, platformLabel, STATUS_LABEL } from "@/lib/format";
import type { PublicationListItem } from "@/lib/queries";
import { appearanceLayoutPresentation, cardPresentation, useNativeTheme } from "@/theme";

/** Between two cards of one list. */
export const POST_CARD_GAP = 10;
const THUMBNAIL = 58;
const PADDING = { paddingHorizontal: 15, paddingVertical: 14 } as const;

export function publicationTitle(publication: PublicationListItem) {
  return (
    publication.source_text?.trim() ||
    publication.title?.trim() ||
    publication.renditions?.find((rendition) => rendition.body?.trim())?.body ||
    "Untitled post"
  );
}

/** A post in any list: when, how it stands, its words, its picture and where it goes. */
export const PostCard = memo(function PostCard({
  at,
  children,
  detail,
  onPress,
  post,
  showStatus = true,
}: {
  /** The time it went or goes out, as the large thing on the card. */
  at?: string | null;
  /** Reasons and actions under the post. They stay outside its own press. */
  children?: ReactNode;
  /** Quiet words at the end of the card, such as when it was edited. */
  detail?: string;
  onPress: (post: PublicationListItem) => void;
  post: PublicationListItem;
  showStatus?: boolean;
}) {
  const { manifest } = useNativeTheme();
  const { colors, shape, spacing, typography } = manifest;
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const card = cardPresentation(manifest);
  const title = publicationTitle(post);
  const time = formatTime(at);
  const platforms = (post.renditions ?? []).map(({ platform }) => platform);
  const image = post.media?.find((media) => media.mime_type?.startsWith("image/"));
  const label = [
    time,
    showStatus && (STATUS_LABEL[post.status] ?? post.status),
    title,
    detail,
    [...new Set(platforms.filter(Boolean).map(platformLabel))].join(", "),
  ]
    .filter(Boolean)
    .join(". ");
  const body = (
    <PressableSurface
      accessibilityLabel={label}
      onPress={() => onPress(post)}
      style={[
        children ? { borderRadius: card.borderRadius } : [card, styles.shadow],
        PADDING,
        { gap: spacing.small },
      ]}
    >
      {time || showStatus ? (
        <View style={stacked ? styles.stack : styles.top}>
          {time ? (
            <View style={{ flexShrink: 1 }}>
              <Figure size="small" value={time} />
            </View>
          ) : null}
          {showStatus ? <PostStatus status={post.status} /> : null}
        </View>
      ) : null}
      <View style={{ flexDirection: "row", gap: spacing.medium }}>
        <NativeText
          numberOfLines={3}
          style={[typography.bodyLarge, { color: colors.onSurface, flex: 1, fontSize: 15 }]}
        >
          {title}
        </NativeText>
        {image?.url ? (
          <View
            style={{
              backgroundColor: colors.surfaceContainer,
              borderRadius: shape.medium,
              height: THUMBNAIL,
              overflow: "hidden",
              width: THUMBNAIL,
            }}
          >
            <MediaImage
              uri={image.url}
              size="md"
              contentFit="cover"
              style={StyleSheet.absoluteFill}
            />
          </View>
        ) : null}
      </View>
      {platforms.length || detail ? (
        <View style={stacked ? styles.stack : styles.top}>
          <View style={{ flexShrink: 1 }}>
            <NetworkMarks platforms={platforms} size={15} />
          </View>
          {detail ? <BodyText>{detail}</BodyText> : null}
        </View>
      ) : null}
    </PressableSurface>
  );
  if (!children) return body;
  return (
    <View style={[card, styles.shadow]}>
      {body}
      <View style={{ gap: spacing.medium, paddingBottom: 14, paddingHorizontal: 15 }}>
        {children}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  shadow: { shadowOffset: { height: 4, width: 0 } },
  stack: { alignItems: "flex-start", gap: 6 },
  top: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
});
