import { NativeText } from "@/components/native-text";
import { AccountAvatar } from "@/components/account-avatar";
import { DitherPressable } from "@/components/dither-pressable";
import { MediaImage } from "@/components/media-image";
import { PlatformIcon } from "@/components/platform-icon";
import { StyleSheet, View } from "react-native";

import { BodyText, StatusBadge } from "@/components/ui";
import { ThemeIcon } from "@/components/theme-icon";
import { useAccounts, type PublicationListItem } from "@/lib/queries";
import { accountHandle, platformLabel, STATUS_LABEL } from "@/lib/format";
import { useNativeTheme } from "@/theme";

function publicationTitle(publication: PublicationListItem) {
  return (
    publication.source_text?.trim() ||
    publication.title?.trim() ||
    publication.renditions?.find((rendition) => rendition.body?.trim())?.body ||
    "Untitled post"
  );
}

export function PublicationRow({
  publication,
  onPress,
  detail,
  showStatus = false,
}: {
  publication: PublicationListItem;
  onPress: () => void;
  detail: string;
  showStatus?: boolean;
}) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const accounts = useAccounts();
  const title = publicationTitle(publication);
  const platforms = new Map<string, string | undefined>();
  for (const { platform, social_account_id } of publication.renditions ?? []) {
    if (platform && !platforms.has(platform)) platforms.set(platform, social_account_id);
  }
  const destinations = Array.from(platforms, ([platform, accountId]) => ({
    platform,
    label: platformLabel(platform),
    account: accounts.data?.find((candidate) => candidate.id === accountId),
  }));
  const rowLabel = [
    title,
    detail,
    showStatus && (STATUS_LABEL[publication.status] ?? publication.status),
    destinations.map(({ label }) => label).join(", "),
  ]
    .filter(Boolean)
    .join(". ");
  const image = publication.media?.find((media) => media.mime_type?.startsWith("image/"));
  return (
    <DitherPressable
      radius={shape.medium}
      focusColor={colors.focus}
      accessibilityRole="button"
      accessibilityLabel={rowLabel}
      onPress={onPress}
      style={({ pressed }) => [
        {
          flexDirection: "row",
          alignItems: "center",
          gap: spacing.medium,
          paddingVertical: spacing.medium,
          minHeight: 80,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.outlineVariant,
          opacity: pressed ? 0.6 : 1,
        },
      ]}
    >
      {image?.url ? (
        <MediaImage
          uri={image.url}
          size="md"
          contentFit="cover"
          style={{ width: 64, height: 56, borderRadius: shape.medium }}
        />
      ) : null}
      <View style={{ flex: 1, gap: spacing.extraSmall }}>
        <NativeText numberOfLines={2} style={[typography.bodyLarge, { color: colors.onSurface }]}>
          {title}
        </NativeText>
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: spacing.small,
          }}
        >
          <BodyText>{detail}</BodyText>
          {showStatus ? <StatusBadge status={publication.status} /> : null}
        </View>
        {destinations.length > 0 && (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              gap: spacing.small,
              marginTop: spacing.extraSmall,
            }}
          >
            {destinations.map(({ platform, label, account }) => {
              if (!account || (destinations.length > 1 && !account.account_avatar_url)) {
                return <PlatformIcon key={platform} platform={platform} size={16} />;
              }
              return (
                <View
                  key={platform}
                  style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" }}
                >
                  <AccountAvatar
                    name={accountHandle(account.account_username, label, platform, account.alias)}
                    platform={platform}
                    avatarUrl={account.account_avatar_url}
                    size={28}
                  />
                  {label === "YouTube" ? (
                    <NativeText
                      style={[
                        typography.labelMedium,
                        { color: colors.onSurfaceVariant, flexShrink: 1 },
                      ]}
                    >
                      YouTube
                    </NativeText>
                  ) : null}
                </View>
              );
            })}
          </View>
        )}
      </View>
      <ThemeIcon role="disclosure" size={16} tintColor={colors.onSurfaceVariant} />
    </DitherPressable>
  );
}
