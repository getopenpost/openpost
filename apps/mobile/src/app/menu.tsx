import { openPostBootstrapQueryKeys, type AppBootstrap } from "@openpost/query-catalog";
import { useQueryClient } from "@tanstack/react-query";
import { router, Stack } from "expo-router";
import { useState, useSyncExternalStore } from "react";
import { ActivityIndicator, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { WorkspaceAvatar } from "@/components/account-avatar";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { IconTile } from "@/components/icon-tile";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { WorkspaceHead } from "@/components/menu/workspace-head";
import { BodyText, Screen } from "@/components/ui";
import { signOut } from "@/lib/auth";
import { openLink } from "@/lib/open-link";
import { useWorkspaceCapabilities, useWorkspaceId, useWorkspaces } from "@/lib/queries";
import { getServer } from "@/lib/server";
import { useWorkspaceSwitch } from "@/lib/use-workspace-switch";
import { getThemePreference, subscribeThemePreference, useNativeTheme } from "@/theme";

const OTHERS_SHOWN = 3;
const SCHEME = { system: "System", light: "Light", dark: "Dark" };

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
  const scheme = useSyncExternalStore(subscribeThemePreference, getThemePreference);
  const [leaving, setLeaving] = useState(false);
  const server = getServer();
  const host = server && !server.isHosted ? new URL(server.baseUrl).host : "";
  const busy = selection.selected !== null;
  const others = workspaces.filter(({ id }) => id !== activeId);
  // One more than fits is shown instead of a row that only opens it.
  const shown = others.length > OTHERS_SHOWN + 1 ? others.slice(0, OTHERS_SHOWN) : others;

  async function leave() {
    if (!(await signOut())) throw new Error("The sign-in session changed");
    router.dismissAll();
    router.replace("/");
  }

  return (
    <Screen safeTop={false}>
      <Stack.Screen options={{ title: "" }} />
      <ScrollView
        contentContainerStyle={{
          gap: spacing.extraLarge,
          padding: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge + insets.bottom,
        }}
      >
        <WorkspaceHead
          email={email}
          host={host}
          workspace={workspaces.find(({ id }) => id === activeId)}
        />
        {others.length ? (
          <RowGroup title="Switch to">
            {shown.map((workspace) => (
              <PressableRow
                key={workspace.id}
                accessibilityHint="Opens this workspace"
                accessibilityState={{ busy: selection.selected === workspace.id }}
                disabled={busy}
                haptic="selection"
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
                  ) : null
                }
                onPress={() => void switchTo(workspace.id)}
              />
            ))}
            {shown.length < others.length ? (
              <PressableRow
                chevron
                disabled={busy}
                leading={<IconTile icon="workspace" />}
                title="All workspaces"
                value={String(workspaces.length)}
                onPress={() =>
                  router.push({ pathname: "/onboarding/workspace", params: { mode: "switch" } })
                }
              />
            ) : null}
          </RowGroup>
        ) : null}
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
            value={SCHEME[scheme]}
            onPress={() => router.push("/appearance")}
          />
          <PressableRow
            chevron
            leading={<IconTile icon="info" />}
            title="Privacy"
            onPress={() => router.push("/privacy")}
          />
          <PressableRow
            accessibilityRole="link"
            leading={<IconTile icon="help" />}
            title="Help"
            onPress={() => void openLink("https://openpo.st/docs")}
          />
          {server ? (
            <PressableRow
              accessibilityRole="link"
              leading={<IconTile icon="views" />}
              title="Open web app"
              detail="Accounts and workspace settings"
              onPress={() => void openLink(server.baseUrl)}
            />
          ) : null}
          {host ? (
            <PressableRow
              chevron
              leading={<IconTile icon="workspace" />}
              title="Proxy headers"
              onPress={() => router.push("/proxy-headers")}
            />
          ) : null}
        </RowGroup>
        <RowGroup>
          <PressableRow
            disabled={busy}
            leading={<IconTile icon="account" />}
            title="Sign out"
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
