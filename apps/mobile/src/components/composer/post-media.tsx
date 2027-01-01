import { useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";

import { BottomDrawer } from "@/components/bottom-drawer";
import { MediaImage } from "@/components/media-image";
import { NativeText } from "@/components/native-text";
import { PressableRow, PressableSurface, RowGroup } from "@/components/pressable-row";
import { RoleIcon } from "@/components/role-icon";
import { Button, TextField } from "@/components/ui";
import type { Attachment, ComposerAttachments } from "@/lib/composer/attachments";
import { useNativeTheme, withAlpha } from "@/theme";

const HEIGHT = 184;

/** The pictures of a post, large. Tapping one opens its description, place and ways out. */
export function PostMedia({
  attachments,
  media,
}: {
  attachments: readonly Attachment[];
  media: ComposerAttachments;
}) {
  const { spacing } = useNativeTheme().manifest;
  const { width } = useWindowDimensions();
  const [openId, setOpenId] = useState<string | null>(null);
  const openIndex = attachments.findIndex((item) => item.localId === openId);
  if (!attachments.length) return null;
  const cards = attachments.map((item) => (
    <MediaCard
      key={item.localId}
      attachment={item}
      // The next picture shows at the edge, so it is clear there are more.
      width={attachments.length > 1 ? Math.min(width * 0.72, 320) : undefined}
      onOpen={() => setOpenId(item.localId)}
      onReplace={() => void media.replaceAttachment(item.localId)}
    />
  ));
  return (
    <>
      {attachments.length > 1 ? (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          style={{ marginHorizontal: -spacing.large }}
          contentContainerStyle={{ gap: spacing.small, paddingHorizontal: spacing.large }}
        >
          {cards}
        </ScrollView>
      ) : (
        cards
      )}
      {openIndex >= 0 ? (
        <MediaSheet
          attachment={attachments[openIndex]}
          index={openIndex}
          count={attachments.length}
          media={media}
          onDismiss={() => setOpenId(null)}
        />
      ) : null}
    </>
  );
}

function kind(attachment: Attachment) {
  return attachment.mimeType.startsWith("video/") ? "video" : "image";
}

function MediaPicture({ attachment, height }: { attachment: Attachment; height: number }) {
  const { colors, shape } = useNativeTheme().manifest;
  const radius = { borderRadius: shape.large, height, width: "100%" as const };
  return (
    <View style={[radius, { overflow: "hidden" }]}>
      {attachment.uri && kind(attachment) === "image" ? (
        <MediaImage uri={attachment.uri} contentFit="cover" style={radius} />
      ) : (
        <View style={[styles.center, radius, { backgroundColor: colors.surfaceContainer, gap: 8 }]}>
          <RoleIcon role={kind(attachment)} size={32} tintColor={colors.onSurfaceVariant} />
          <NativeText numberOfLines={1} style={{ color: colors.onSurfaceVariant, maxWidth: "80%" }}>
            {attachment.filename}
          </NativeText>
        </View>
      )}
      {attachment.status === "uploading" || attachment.status === "error" ? (
        <View
          accessible
          accessibilityLabel={
            attachment.status === "error"
              ? `Upload failed for ${attachment.filename}`
              : `Uploading ${attachment.filename}`
          }
          accessibilityRole={attachment.status === "error" ? "alert" : "progressbar"}
          style={[
            styles.center,
            StyleSheet.absoluteFill,
            { backgroundColor: withAlpha(colors.surface, 0.7) },
          ]}
        >
          {attachment.status === "error" ? (
            <RoleIcon role="warning" size={26} tintColor={colors.onSurface} />
          ) : (
            <ActivityIndicator color={colors.onSurface} />
          )}
        </View>
      ) : null}
    </View>
  );
}

function MediaCard({
  attachment,
  onOpen,
  onReplace,
  width,
}: {
  attachment: Attachment;
  onOpen: () => void;
  onReplace: () => void;
  width?: number;
}) {
  const { colors, shape, typography } = useNativeTheme().manifest;
  const described = Boolean(attachment.altText.trim());
  const chip = { backgroundColor: colors.surface, borderRadius: shape.full };
  return (
    <View style={{ width: width ?? "100%" }}>
      <PressableSurface
        accessibilityLabel={`${attachment.filename}, ${described ? "described" : "no description"}`}
        accessibilityHint="Opens its description and actions"
        onPress={onOpen}
        style={{ borderRadius: shape.large }}
      >
        <MediaPicture attachment={attachment} height={HEIGHT} />
        <View pointerEvents="none" style={[styles.described, chip]}>
          {described ? <RoleIcon role="check" size={14} tintColor={colors.onSurface} /> : null}
          <NativeText
            maxFontSizeMultiplier={1.5}
            style={[typography.labelMedium, { color: colors.onSurface }]}
          >
            {described ? "Described" : "Add description"}
          </NativeText>
        </View>
      </PressableSurface>
      <PressableSurface
        accessibilityLabel={`Replace ${attachment.filename}`}
        containerStyle={styles.replace}
        hitSlop={4}
        onPress={onReplace}
        pressedColor={colors.surfaceContainer}
        style={[styles.center, styles.replaceButton, chip]}
      >
        <RoleIcon role="gallery" size={20} tintColor={colors.onSurface} />
      </PressableSurface>
    </View>
  );
}

function MediaSheet({
  attachment,
  count,
  index,
  media,
  onDismiss,
}: {
  attachment: Attachment;
  count: number;
  index: number;
  media: ComposerAttachments;
  onDismiss: () => void;
}) {
  const { spacing } = useNativeTheme().manifest;
  const noun = kind(attachment);
  return (
    <BottomDrawer open title={noun === "video" ? "Video" : "Image"} onDismiss={onDismiss}>
      <MediaPicture attachment={attachment} height={220} />
      <TextField
        value={attachment.altText}
        onChangeText={(text) => media.setAttachmentAlt(attachment.localId, text)}
        accessibilityLabel={`Description of ${attachment.filename}`}
        placeholder={`Describe this ${noun}`}
        multiline
        textAlignVertical="top"
        style={{ minHeight: 96, paddingVertical: spacing.medium }}
      />
      <RowGroup>
        {index > 0 ? (
          <PressableRow
            icon="back"
            title="Move earlier"
            onPress={() => media.moveAttachment(index, -1)}
          />
        ) : null}
        {index < count - 1 ? (
          <PressableRow
            icon="next"
            title="Move later"
            onPress={() => media.moveAttachment(index, 1)}
          />
        ) : null}
        <PressableRow
          icon="delete"
          tone="destructive"
          title="Remove"
          onPress={() => {
            onDismiss();
            media.removeAttachment(attachment.localId);
          }}
        />
      </RowGroup>
      <Button title="Done" intent="focal" onPress={onDismiss} />
    </BottomDrawer>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
  described: {
    alignItems: "center",
    bottom: 10,
    flexDirection: "row",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    position: "absolute",
    start: 10,
  },
  replace: { end: 10, position: "absolute", top: 10 },
  replaceButton: { height: 40, minHeight: 40, width: 40 },
});
