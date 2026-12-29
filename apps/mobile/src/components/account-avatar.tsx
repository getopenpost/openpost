// Shared native account and workspace identity.
//
// Every account surface renders this instead of a standalone PlatformIcon: the
// provider avatar when one exists, a DOM-free monogram fallback otherwise, and
// the platform mark from the generated catalogue in both cases, except YouTube,
// whose compact attribution uses the provider's text label. Workspace
// identity uses the same avatar/monogram treatment with an optional colour
// ring and no platform mark. Both are decorative to screen readers because the
// adjacent text already names the account or workspace.

import { Image } from "expo-image";
import { memo, useMemo, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import { NativeText } from "@/components/native-text";
import { PlatformIcon, platformIconSupportsBadge } from "@/components/platform-icon";
import { getToken, subscribeToken } from "@/lib/api/token-store";
import { accountInitials, avatarImageSource } from "@/lib/avatar-source";
import { getServer, subscribeServer } from "@/lib/server";
import { useProxyMediaSource } from "@/lib/use-proxy-media-source";
import { useNativeTheme } from "@/theme";

export interface AccountAvatarProps {
  name: string;
  platform: string;
  avatarUrl?: string | null;
  size?: number;
  testID?: string;
}

export interface WorkspaceAvatarProps {
  name: string;
  avatarUrl?: string | null;
  color?: string | null;
  size?: number;
  testID?: string;
}

export function AccountAvatar({ size = 36, ...props }: AccountAvatarProps) {
  return <Avatar {...props} size={size} />;
}

export function WorkspaceAvatar({ size = 32, ...props }: WorkspaceAvatarProps) {
  return <Avatar {...props} size={size} />;
}

const Avatar = memo(function Avatar({
  name,
  platform,
  avatarUrl,
  color,
  size,
  testID,
}: WorkspaceAvatarProps & { platform?: string; size: number }) {
  const { colors, typography } = useNativeTheme().manifest;
  const server = useSyncExternalStore(subscribeServer, getServer);
  const token = useSyncExternalStore(subscribeToken, getToken);
  const source = useMemo(
    () =>
      avatarUrl
        ? avatarImageSource(avatarUrl, server?.baseUrl ?? "", token, server?.headers)
        : null,
    [avatarUrl, server, token],
  );
  const [failed, setFailed] = useState<typeof source>();
  const ring = color ? { borderWidth: 2, borderColor: color } : null;
  const proxy = useProxyMediaSource(source);
  const showImage = Boolean(proxy.source) && !proxy.failed && failed !== source;
  const badgeSize = Math.max(14, Math.round(size * 0.45));
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID={testID}
      style={{ width: size, height: size, flexShrink: 0 }}
    >
      {showImage ? (
        <Image
          source={proxy.source!}
          // Public avatars are cacheable; only credentialed previews opt out.
          cachePolicy={source?.cacheable ? "memory-disk" : "none"}
          recyclingKey={proxy.source!.uri}
          contentFit="cover"
          onError={() => setFailed(source)}
          style={[StyleSheet.absoluteFill, { borderRadius: size / 2 }, ring]}
        />
      ) : (
        <View
          style={{
            ...ring,
            width: size,
            height: size,
            borderRadius: size / 2,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.secondaryContainer,
          }}
        >
          <NativeText
            adjustsFontSizeToFit
            numberOfLines={1}
            maxFontSizeMultiplier={1}
            style={[
              typography.labelLarge,
              {
                color: colors.onSecondaryContainer,
                lineHeight: undefined,
                fontSize: Math.round(size * 0.36),
              },
            ]}
          >
            {accountInitials(name)}
          </NativeText>
        </View>
      )}
      {platform && platformIconSupportsBadge(platform) ? (
        <View
          style={{
            position: "absolute",
            end: -2,
            bottom: -2,
            width: badgeSize,
            height: badgeSize,
            borderRadius: badgeSize / 2,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: colors.surface,
            borderWidth: 1,
            borderColor: colors.outlineVariant,
          }}
        >
          <PlatformIcon platform={platform} size={badgeSize - 6} />
        </View>
      ) : null}
    </View>
  );
});
