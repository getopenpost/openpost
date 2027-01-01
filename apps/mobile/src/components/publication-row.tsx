import { NativeText } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { MediaImage } from "@/components/media-image";
import { PlatformIcon } from "@/components/platform-icon";
import { memo } from "react";
import { StyleSheet, View } from "react-native";

import { BodyText, StatusBadge } from "@/components/ui";
import type { PublicationListItem } from "@/lib/queries";
import { platformLabel, STATUS_LABEL } from "@/lib/format";
import { useNativeTheme } from "@/theme";

export function publicationTitle(publication: PublicationListItem) {
  return (
    publication.source_text?.trim() ||
    publication.title?.trim() ||
    publication.renditions?.find((rendition) => rendition.body?.trim())?.body ||
    "Untitled post"
  );
}

export const PublicationRow = memo(function PublicationRow({
  publication,
  onPress,
  detail,
  showStatus = false,
}: {
  publication: PublicationListItem;
  onPress: (publication: PublicationListItem) => void;
  detail: string;
  showStatus?: boolean;
}) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const title = publicationTitle(publication);
  const platforms = Array.from(
    new Set((publication.renditions ?? []).map(({ platform }) => platform).filter(Boolean)),
  );
  const rowLabel = [
    title,
    detail,
    showStatus && (STATUS_LABEL[publication.status] ?? publication.status),
    platforms.map(platformLabel).join(", "),
  ]
    .filter(Boolean)
    .join(". ");
  const image = publication.media?.find((media) => media.mime_type?.startsWith("image/"));
  return (
    <PressableSurface
      accessibilityRole="button"
      accessibilityLabel={rowLabel}
      onPress={() => onPress(publication)}
      containerStyle={{
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.outlineVariant,
      }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.medium,
        paddingVertical: spacing.medium,
        minHeight: 72,
      }}
    >
      <View style={{ flex: 1, gap: spacing.extraSmall }}>
        <NativeText numberOfLines={2} style={[typography.bodyLarge, { color: colors.onSurface }]}>
          {title}
        </NativeText>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            columnGap: spacing.small,
            rowGap: spacing.extraSmall,
          }}
        >
          <BodyText>{detail}</BodyText>
          {showStatus ? <StatusBadge status={publication.status} /> : null}
          {platforms.map((platform) => (
            <PlatformIcon key={platform} platform={platform} size={15} />
          ))}
        </View>
      </View>
      {image?.url ? (
        <View
          style={{
            width: 56,
            height: 56,
            borderRadius: shape.medium,
            backgroundColor: colors.surfaceContainer,
            overflow: "hidden",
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
    </PressableSurface>
  );
});
