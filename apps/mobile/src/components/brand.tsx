import { NativeText as Text } from "@/components/native-text";
import { Image } from "expo-image";
import { useSyncExternalStore, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { appBrandingQueryOptions, defaultAppBranding } from "@openpost/query-catalog";
import { mobileQueryAPI } from "@/lib/query-api";
import { useWorkspaceId } from "@/lib/queries";
import { getServer, subscribeServer } from "@/lib/server";
import { getToken, subscribeToken } from "@/lib/api/token-store";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import { type NativeTextRole, useNativeTheme } from "@/theme";

export function Brand({
  compact = false,
  workspace = false,
  style,
}: {
  compact?: boolean;
  workspace?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, typography } = useNativeTheme().manifest;
  const workspaceId = useWorkspaceId();
  const server = useSyncExternalStore(subscribeServer, getServer);
  const token = useSyncExternalStore(subscribeToken, getToken);
  const branding = useQuery({
    ...appBrandingQueryOptions(mobileQueryAPI, workspaceId ?? ""),
    enabled: workspace && Boolean(workspaceId && token),
  });
  const profile =
    workspace && token ? (branding.data?.effective ?? defaultAppBranding) : defaultAppBranding;
  const [failed, setFailed] = useState<string[]>([]);
  const image =
    profile.logo?.url && !failed.includes(profile.logo.url) ? profile.logo.url : undefined;
  // Only server-generated, same-origin branding paths receive the bearer credential.
  const base = server?.baseUrl;
  const imageURL = image && base ? new URL(image, base) : undefined;
  const safe =
    imageURL &&
    base &&
    imageURL.origin === new URL(base).origin &&
    imageURL.pathname.startsWith("/api/v1/app-branding/");
  const size = compact ? 28 : 48;

  return (
    <View accessible accessibilityLabel={profile.display_name} style={[styles.brand, style]}>
      <Image
        source={
          safe
            ? {
                uri: imageURL.toString(),
                headers: token ? { Authorization: `Bearer ${token}` } : {},
              }
            : require("../../assets/images/icon.png")
        }
        cachePolicy="none"
        recyclingKey={safe ? imageURL.toString() : "openpost"}
        onError={() => {
          if (image) setFailed((current) => [...current, image]);
        }}
        style={{
          width: size,
          height: size,
          borderRadius: safe ? 0 : compact ? 10 : 14,
        }}
        contentFit="contain"
        accessible={false}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
      <Text
        numberOfLines={compact ? 1 : undefined}
        maxFontSizeMultiplier={compact ? 1.5 : undefined}
        style={[
          styles.wordmark,
          compact ? compactWordmark(typography.titleLarge) : typography.titleLarge,
          { color: colors.onSurface },
        ]}
      >
        {profile.display_name}
      </Text>
    </View>
  );
}

/** The title role at three quarters, so the name sits level with the 28-point mark. */
function compactWordmark(title: NativeTextRole): NativeTextRole {
  return {
    ...title,
    fontSize: title.fontSize * 0.75,
    letterSpacing: title.letterSpacing * 0.75,
    lineHeight: title.lineHeight * 0.75,
  };
}

const styles = StyleSheet.create({
  brand: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    flexShrink: 1,
  },
  wordmark: {
    flexShrink: 1,
  },
});
