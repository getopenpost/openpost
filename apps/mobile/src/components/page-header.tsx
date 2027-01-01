import { router } from "expo-router";
import type { ReactNode } from "react";
import { View } from "react-native";

import { WorkspaceAvatar } from "@/components/account-avatar";
import { NativeText } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { PageTitle } from "@/components/ui";
import { useWorkspaceId, useWorkspaces } from "@/lib/queries";
import { useNativeTheme } from "@/theme";

/**
 * The top of every tab: the page in large type, its one or two round actions, and the workspace's
 * picture, which opens the menu.
 */
export function PageHeader({
  actions,
  detail,
  title,
}: {
  /** `RoundButton`s. Two at most, so the title keeps its room. */
  actions?: ReactNode;
  detail?: string;
  title: string;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  return (
    <View
      style={{
        alignItems: "center",
        flexDirection: "row",
        gap: 10,
        minHeight: 68,
        paddingBottom: spacing.medium,
        paddingHorizontal: spacing.large + 4,
        paddingTop: spacing.small,
      }}
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        <PageTitle numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
          {title}
        </PageTitle>
        {detail ? (
          <NativeText style={[typography.bodyMedium, { color: colors.onSurfaceVariant }]}>
            {detail}
          </NativeText>
        ) : null}
      </View>
      {actions}
      <MenuAvatar />
    </View>
  );
}

function MenuAvatar() {
  const { shape } = useNativeTheme().manifest;
  const workspaces = useWorkspaces();
  const workspaceId = useWorkspaceId();
  const workspace = workspaces.data?.find((candidate) => candidate.id === workspaceId);
  return (
    <PressableSurface
      accessibilityLabel={workspace?.name ? `Menu, ${workspace.name}` : "Menu"}
      onPress={() => router.push("/menu")}
      style={{ borderRadius: shape.full }}
    >
      <WorkspaceAvatar
        name={workspace?.name ?? ""}
        avatarUrl={workspace?.avatar_url}
        color={workspace?.color}
        size={44}
      />
    </PressableSurface>
  );
}
