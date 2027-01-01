import { router } from "expo-router";
import { Linking, StyleSheet, View } from "react-native";
import { MediaImage } from "@/components/media-image";
import { NativeText } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText, IconButton } from "@/components/ui";
import { platformLabel } from "@/lib/format";
import type { Comment } from "@/lib/inbox/api";
import { useNativeTheme } from "@/theme";

const THUMBNAIL = 38;

/** The post a comment belongs to, as one line above the conversation. */
export function ThreadPost({ comment }: { comment: Comment }) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const title = comment.publication_title?.trim() || comment.publication_excerpt?.trim() || "";
  const about = comment.kind === "comment";
  const url = /^https?:\/\//.test(comment.provider_post_url ?? "")
    ? comment.provider_post_url
    : undefined;
  const id = comment.publication_id;
  if (!about && !url) return null;
  const label = about
    ? "On your post"
    : comment.kind === "review"
      ? "A review of your business"
      : "Mentioned you";
  const words = about ? title || "The original post is unavailable." : "";
  const copy = (
    <>
      {comment.publication_thumbnail_url ? (
        <MediaImage
          uri={comment.publication_thumbnail_url}
          size="md"
          contentFit="cover"
          style={{ borderRadius: shape.small, height: THUMBNAIL, width: THUMBNAIL }}
        />
      ) : null}
      <View style={styles.copy}>
        <BodyText style={typography.labelMedium}>{label}</BodyText>
        {words ? (
          <NativeText
            numberOfLines={1}
            style={[typography.bodyMedium, { color: colors.onSurface }]}
          >
            {words}
          </NativeText>
        ) : null}
      </View>
    </>
  );
  const row = [styles.row, { gap: spacing.medium, paddingVertical: spacing.small }];
  return (
    <View
      style={[
        styles.row,
        {
          borderBottomColor: colors.outline,
          borderBottomWidth: StyleSheet.hairlineWidth,
          gap: spacing.extraSmall,
          paddingHorizontal: spacing.large,
        },
      ]}
    >
      {about && id ? (
        <PressableSurface
          accessibilityHint="Opens the post"
          accessibilityLabel={`${label}, ${words}`}
          containerStyle={styles.copy}
          onPress={() => router.push({ pathname: "/publications/[id]", params: { id } })}
          style={row}
        >
          {copy}
          <ThemeIcon role="disclosure" size={18} tintColor={colors.onSurfaceVariant} />
        </PressableSurface>
      ) : (
        <View style={[styles.copy, row]}>{copy}</View>
      )}
      {url ? (
        <IconButton
          label={`Open on ${platformLabel(comment.platform)}`}
          role="link"
          onPress={() => void Linking.openURL(url)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  copy: { flex: 1, minWidth: 0 },
  row: { alignItems: "center", flexDirection: "row" },
});
