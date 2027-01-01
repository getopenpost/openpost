import type { MediaListItem } from "@openpost/query-catalog";
import { memo, type ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { mediaKind, mediaTypeLabel, playLength } from "@/components/media/media-words";
import type { Upload } from "@/components/media/use-uploads";
import { MediaImage } from "@/components/media-image";
import { NativeText } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { RoleIcon, type IconRole } from "@/components/role-icon";
import { useNativeTheme, withAlpha } from "@/theme";

/** A file in the library. The picture says what it is, so only its length is written on it. */
export const MediaTile = memo(function MediaTile({
  item,
  onOpen,
  size,
}: {
  item: MediaListItem;
  onOpen: (item: MediaListItem) => void;
  size: number;
}) {
  const kind = mediaKind(item.mime_type);
  const name = item.original_filename || "Untitled";
  const length = kind === "image" ? "" : playLength(item.duration_ms);
  return (
    <Tile
      label={[item.alt_text || name, mediaTypeLabel(item.mime_type), length]
        .filter(Boolean)
        .join(", ")}
      onPress={() => onOpen(item)}
      size={size}
    >
      {kind === "image" || kind === "video" ? (
        <MediaImage
          // A video has no thumbnail of its own, only the frame the server took from it.
          uri={kind === "video" ? item.thumbnail_url || item.url : item.url}
          size="md"
          contentFit="cover"
          style={StyleSheet.absoluteFill}
        />
      ) : (
        <FileName icon={kind === "audio" ? "play" : "drafts"} name={name} />
      )}
      {kind === "video" || length ? <Length length={length} /> : null}
    </Tile>
  );
});

/** A file on its way. It sits where it will stay, with its own progress or its own failure. */
export const UploadTile = memo(function UploadTile({
  onOpen,
  size,
  upload,
}: {
  onOpen: (upload: Upload) => void;
  size: number;
  upload: Upload;
}) {
  const { colors, typography } = useNativeTheme().manifest;
  const { file, problem } = upload;
  const image = file.mimeType.startsWith("image/");
  return (
    <Tile
      label={problem ? `${file.filename} was not uploaded` : `Uploading ${file.filename}`}
      onPress={problem ? () => onOpen(upload) : undefined}
      size={size}
    >
      {image ? (
        <MediaImage uri={file.uri} contentFit="cover" style={StyleSheet.absoluteFill} />
      ) : (
        <FileName icon="video" name={file.filename} />
      )}
      <View
        style={[
          StyleSheet.absoluteFill,
          styles.center,
          { backgroundColor: withAlpha(colors.surface, 0.72), gap: 6 },
        ]}
      >
        {problem ? (
          <>
            <RoleIcon role="warning" size={24} tintColor={colors.error} />
            <NativeText
              maxFontSizeMultiplier={1.4}
              style={[typography.labelMedium, { color: colors.onSurface }]}
            >
              Not uploaded
            </NativeText>
          </>
        ) : (
          <ActivityIndicator color={colors.onSurface} />
        )}
      </View>
    </Tile>
  );
});

function Tile({
  children,
  label,
  onPress,
  size,
}: {
  children: ReactNode;
  label: string;
  onPress?: () => void;
  size: number;
}) {
  const { colors } = useNativeTheme().manifest;
  return (
    <PressableSurface
      accessibilityLabel={label}
      accessibilityState={{ busy: !onPress }}
      disabled={!onPress}
      haptic="selection"
      onPress={onPress}
      style={{
        backgroundColor: colors.surfaceContainer,
        borderRadius: 0,
        height: size,
        overflow: "hidden",
        width: size,
      }}
    >
      {children}
    </PressableSurface>
  );
}

function FileName({ icon, name }: { icon: IconRole; name: string }) {
  const { colors, typography } = useNativeTheme().manifest;
  return (
    <View style={[styles.center, { gap: 8, padding: 10 }]}>
      <RoleIcon role={icon} size={26} tintColor={colors.onSurfaceVariant} />
      <NativeText
        ellipsizeMode="middle"
        maxFontSizeMultiplier={1.3}
        numberOfLines={2}
        style={[typography.labelMedium, { color: colors.onSurfaceVariant, textAlign: "center" }]}
      >
        {name}
      </NativeText>
    </View>
  );
}

function Length({ length }: { length: string }) {
  const { colors, shape, typography } = useNativeTheme().manifest;
  return (
    <View
      style={[
        styles.length,
        { backgroundColor: withAlpha(colors.surface, 0.86), borderRadius: shape.full },
      ]}
    >
      {length ? (
        <NativeText
          maxFontSizeMultiplier={1.4}
          style={[
            typography.labelMedium,
            { color: colors.onSurface, fontVariant: ["tabular-nums"] },
          ]}
        >
          {length}
        </NativeText>
      ) : (
        <RoleIcon role="play" size={13} tintColor={colors.onSurface} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
  length: { bottom: 6, end: 6, paddingHorizontal: 7, paddingVertical: 2, position: "absolute" },
});
