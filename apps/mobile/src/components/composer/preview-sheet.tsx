import { View } from "react-native";

import { AccountAvatar } from "@/components/account-avatar";
import { BottomDrawer } from "@/components/bottom-drawer";
import { MediaImage } from "@/components/media-image";
import { NativeText } from "@/components/native-text";
import { BodyText, Card } from "@/components/ui";
import type { Attachment } from "@/lib/composer/attachments";
import { accountHandle, platformLabel } from "@/lib/format";
import type { MobileAccount } from "@/lib/queries";
import { useNativeTheme } from "@/theme";

export type PreviewPost = {
  accountId: string;
  platform: string;
  account?: MobileAccount;
  /** The text each part sends, with short links in place. */
  parts: readonly string[];
};

/** The words and pictures each account sends. It does not imitate a network's own page. */
export function PreviewSheet({
  attachments,
  onDismiss,
  posts,
}: {
  attachments: readonly Attachment[];
  onDismiss: () => void;
  posts: readonly PreviewPost[];
}) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const pictures = attachments.filter((item) => item.uri && item.mimeType.startsWith("image/"));
  const videos = attachments.length - pictures.length;
  return (
    <BottomDrawer open title="What each account sends" onDismiss={onDismiss}>
      {posts.length ? null : <BodyText>Choose accounts to see their posts.</BodyText>}
      {posts.map(({ account, accountId, parts, platform }) => {
        const network = platformLabel(platform);
        const name = accountHandle(account?.account_username, network, platform, account?.alias);
        return (
          <Card key={accountId} style={{ gap: spacing.medium }}>
            <View style={{ alignItems: "center", flexDirection: "row", gap: spacing.medium }}>
              <AccountAvatar
                name={name}
                platform={platform}
                avatarUrl={account?.account_avatar_url}
              />
              <View style={{ flex: 1, minWidth: 0 }}>
                <NativeText
                  numberOfLines={1}
                  style={[typography.labelLarge, { color: colors.onSurface }]}
                >
                  {name}
                </NativeText>
                {name === network ? null : <BodyText>{network}</BodyText>}
              </View>
            </View>
            {parts.map((part, index) => (
              <View key={index} style={{ gap: spacing.small }}>
                <NativeText
                  selectable
                  style={[
                    typography.bodyLarge,
                    { color: part.trim() ? colors.onSurface : colors.onSurfaceVariant },
                  ]}
                >
                  {part.trim() ? part : "No text"}
                </NativeText>
              </View>
            ))}
            {pictures.map((item) => (
              <MediaImage
                key={item.localId}
                uri={item.uri!}
                accessibilityLabel={item.altText || "Post image"}
                contentFit="cover"
                style={{ borderRadius: shape.medium, height: 160, width: "100%" }}
              />
            ))}
            {videos ? <BodyText>{videos === 1 ? "1 video" : `${videos} videos`}</BodyText> : null}
          </Card>
        );
      })}
    </BottomDrawer>
  );
}
