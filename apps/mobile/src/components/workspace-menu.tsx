import { openPostBootstrapQueryKeys, type AppBootstrap } from "@openpost/query-catalog";
import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Linking } from "react-native";
import { WorkspaceAvatar } from "@/components/account-avatar";
import { BottomDrawer } from "@/components/bottom-drawer";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText } from "@/components/ui";
import { getWorkspaceId } from "@/lib/api/token-store";
import { getServer } from "@/lib/server";
import { signOut } from "@/lib/auth";
import { useWorkspaceSwitch } from "@/lib/use-workspace-switch";
import { useNativeTheme } from "@/theme";

/** Another workspace is one tap away. Everything about this device lives under More. */
export function WorkspaceMenu({
  onClose,
  workspaces,
}: {
  onClose: () => void;
  workspaces: {
    id: string;
    name?: string | null;
    avatar_url?: string | null;
    color?: string | null;
  }[];
}) {
  const { colors } = useNativeTheme().manifest;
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
  const host = server ? new URL(server.baseUrl).host : "";
  const activeId = getWorkspaceId();
  const busy = selection.selected !== null;

  async function leave() {
    if (!(await signOut())) throw new Error("The sign-in session changed");
    onClose();
    router.replace("/");
  }

  if (leaving) {
    return (
      <ConfirmDrawer
        open
        title="Sign out?"
        body={
          email
            ? `You are signed in as ${email}. Saved posts stay in your workspace.`
            : "Saved posts stay in your workspace."
        }
        confirmLabel="Sign out"
        errorMessage="Could not sign out. Try again."
        onConfirm={leave}
        onDismiss={() => setLeaving(false)}
      />
    );
  }

  return (
    <BottomDrawer compact onDismiss={onClose} open title="Workspaces">
      <RowGroup accessibilityRole="radiogroup" accessibilityLabel="Workspaces">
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
                  size={32}
                />
              }
              title={workspace.name ?? "Workspace"}
              trailing={
                selection.selected === workspace.id ? (
                  <ActivityIndicator color={colors.primary} />
                ) : active ? (
                  <ThemeIcon role="check" size={20} tintColor={colors.primary} />
                ) : null
              }
              onPress={() => {
                if (active) onClose();
                else void switchTo(workspace.id).then((moved) => moved && onClose());
              }}
            />
          );
        })}
      </RowGroup>
      <RowGroup>
        {server ? (
          <PressableRow
            accessibilityRole="link"
            icon="workspace"
            title="Open web app"
            detail="Manage accounts and settings"
            onPress={() => {
              onClose();
              void Linking.openURL(server.baseUrl);
            }}
          />
        ) : null}
        <PressableRow
          disabled={busy}
          icon="account"
          title="Sign out"
          detail={[email, server?.isHosted ? "" : host].filter(Boolean).join("\n")}
          onPress={() => setLeaving(true)}
        />
      </RowGroup>
      {selection.error ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
          {selection.error}
        </BodyText>
      ) : null}
    </BottomDrawer>
  );
}
