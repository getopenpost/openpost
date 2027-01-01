import { openPostBootstrapQueryKeys, type AppBootstrap } from "@openpost/query-catalog";
import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Linking, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WorkspaceAvatar } from "@/components/account-avatar";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { IconTile } from "@/components/icon-tile";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText, Screen } from "@/components/ui";
import { signOut } from "@/lib/auth";
import { useWorkspaceCapabilities, useWorkspaceId, useWorkspaces } from "@/lib/queries";
import { getServer } from "@/lib/server";
import { useWorkspaceSwitch } from "@/lib/use-workspace-switch";
import { useNativeTheme } from "@/theme";

/** Everything that is not one of the four tabs: other workspaces, tools, and this device. */
export default function MenuScreen() {
  const { colors, spacing } = useNativeTheme().manifest;
  const insets = useSafeAreaInsets();
  const canEdit = Boolean(useWorkspaceCapabilities()?.can_edit);
  const workspaces = useWorkspaces().data ?? [];
  const activeId = useWorkspaceId();
  const { selection, switchTo } = useWorkspaceSwitch();
  const queryClient = useQueryClient();
  const [email] = useState(
    () =>
      queryClient
        .getQueriesData<AppBootstrap>({ queryKey: openPostBootstrapQueryKeys.appRoot() })
        .findLast(([, data]) => data?.user)?.[1]?.user?.email,
  );
  const [leaving, setLeaving] = useState(false);
  const server = getServer();
  const host = server && !server.isHosted ? new URL(server.baseUrl).host : "";
  const busy = selection.selected !== null;

  async function leave() {
    if (!(await signOut())) throw new Error("The sign-in session changed");
    router.dismissAll();
    router.replace("/");
  }

  return (
    <Screen safeTop={false}>
      <ScrollView
        contentContainerStyle={{
          gap: spacing.extraLarge,
          padding: spacing.large,
          paddingBottom: spacing.extraLarge + insets.bottom,
        }}
      >
        <RowGroup accessibilityRole="radiogroup" accessibilityLabel="Workspaces" title="Workspaces">
          {workspaces.map((workspace) => {
            const active = workspace.id === activeId;
            return (
              <PressableRow
                key={workspace.id}
                accessibilityRole="radio"
                accessibilityState={{ checked: active, busy: selection.selected === workspace.id }}
                disabled={busy}
                haptic={active ? "none" : "selection"}
                leading={
                  <WorkspaceAvatar
                    name={workspace.name ?? ""}
                    avatarUrl={workspace.avatar_url}
                    color={workspace.color}
                    size={34}
                  />
                }
                title={workspace.name ?? "Workspace"}
                trailing={
                  selection.selected === workspace.id ? (
                    <ActivityIndicator color={colors.primary} />
                  ) : active ? (
                    <ThemeIcon role="check" size={20} tintColor={colors.link} />
                  ) : null
                }
                onPress={() => {
                  if (active) router.back();
                  else void switchTo(workspace.id);
                }}
              />
            );
          })}
        </RowGroup>
        {selection.error ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {selection.error}
          </BodyText>
        ) : null}
        <RowGroup title="Create">
          {canEdit ? (
            <PressableRow
              chevron
              leading={<IconTile icon="drafts" tone="amber" />}
              title="Ideas"
              onPress={() => router.push("/scratchpad")}
            />
          ) : null}
          <PressableRow
            chevron
            leading={<IconTile icon="sparkles" tone="accent" />}
            title="Write with AI"
            onPress={() => router.push("/ideate")}
          />
          <PressableRow
            chevron
            leading={<IconTile icon="gallery" tone="blue" />}
            title="Media"
            onPress={() => router.push("/media")}
          />
          <PressableRow
            chevron
            leading={<IconTile icon="videoProjects" tone="violet" />}
            title="Video projects"
            onPress={() => router.push("/projects")}
          />
          <PressableRow
            chevron
            leading={<IconTile icon="link" tone="green" />}
            title="Links"
            onPress={() => router.push("/links")}
          />
        </RowGroup>
        <RowGroup title="App">
          <PressableRow
            chevron
            leading={<IconTile icon="settings" />}
            title="Appearance"
            onPress={() => router.push("/appearance")}
          />
          <PressableRow
            chevron
            leading={<IconTile icon="info" />}
            title="Privacy"
            onPress={() => router.push("/privacy")}
          />
          {host ? (
            <PressableRow
              chevron
              leading={<IconTile icon="workspace" />}
              title="Proxy headers"
              onPress={() => router.push("/proxy-headers")}
            />
          ) : null}
          <PressableRow
            accessibilityRole="link"
            leading={<IconTile icon="help" />}
            title="Help"
            onPress={() => void Linking.openURL("https://openpo.st/docs")}
          />
          {server ? (
            <PressableRow
              accessibilityRole="link"
              leading={<IconTile icon="views" />}
              title="Open web app"
              detail="Accounts and settings"
              onPress={() => void Linking.openURL(server.baseUrl)}
            />
          ) : null}
        </RowGroup>
        <RowGroup>
          <PressableRow
            disabled={busy}
            leading={<IconTile icon="account" />}
            title="Sign out"
            detail={[email, host].filter(Boolean).join("\n")}
            onPress={() => setLeaving(true)}
          />
        </RowGroup>
      </ScrollView>
      {leaving ? (
        <ConfirmDrawer
          open
          title="Sign out?"
          body="Saved posts stay in your workspace."
          confirmLabel="Sign out"
          errorMessage="Could not sign out. Try again."
          onConfirm={leave}
          onDismiss={() => setLeaving(false)}
        />
      ) : null}
    </Screen>
  );
}
