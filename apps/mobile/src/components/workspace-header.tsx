import { useState } from "react";
import { View } from "react-native";

import { NativeText } from "@/components/native-text";
import { WorkspaceAvatar } from "@/components/account-avatar";
import { PressableSurface } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { WorkspaceMenu } from "@/components/workspace-menu";
import { useWorkspaces, useWorkspaceId } from "@/lib/queries";
import { useNativeTheme } from "@/theme";

/** The one line above every tab: which workspace this is, and the way to another one. */
export function WorkspaceHeader({ children }: { children?: React.ReactNode }) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const workspaces = useWorkspaces();
  const workspaceId = useWorkspaceId();
  const [menuOpen, setMenuOpen] = useState(false);
  const workspace = workspaces.data?.find((candidate) => candidate.id === workspaceId);
  const name = workspace?.name;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.small,
        paddingHorizontal: spacing.large,
      }}
    >
      <PressableSurface
        containerStyle={{ flex: 1, alignItems: "flex-start" }}
        accessibilityLabel={`Open workspace menu${name ? `, ${name}` : ""}`}
        onPress={() => setMenuOpen(true)}
        style={{ flexDirection: "row", alignItems: "center", gap: spacing.small }}
      >
        <WorkspaceAvatar
          name={name ?? ""}
          avatarUrl={workspace?.avatar_url}
          color={workspace?.color}
          size={28}
        />
        <NativeText
          numberOfLines={1}
          maxFontSizeMultiplier={1.5}
          style={[typography.titleMedium, { color: colors.onSurface, flexShrink: 1 }]}
        >
          {name}
        </NativeText>
        <View style={{ transform: [{ rotate: "90deg" }] }}>
          <ThemeIcon role="disclosure" size={14} tintColor={colors.onSurfaceVariant} />
        </View>
      </PressableSurface>
      {children}
      {menuOpen ? (
        <WorkspaceMenu onClose={() => setMenuOpen(false)} workspaces={workspaces.data ?? []} />
      ) : null}
    </View>
  );
}
