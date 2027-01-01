import { router } from "expo-router";
import { useState } from "react";
import { ActivityIndicator, Linking } from "react-native";
import { WorkspaceAvatar } from "@/components/account-avatar";
import { BottomDrawer } from "@/components/bottom-drawer";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText } from "@/components/ui";
import { getWorkspaceId } from "@/lib/api/token-store";
import { getServer } from "@/lib/server";
import { signOut } from "@/lib/auth";
import { errorHaptic } from "@/lib/haptics";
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
  const [signOutBusy, setSignOutBusy] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const server = getServer();
  const activeId = getWorkspaceId();
  const busy = signOutBusy || selection.selected !== null;

  async function leave() {
    setSignOutBusy(true);
    setSignOutError(null);
    try {
      if (await signOut()) {
        onClose();
        router.replace("/");
        return;
      }
      setSignOutError("Your session changed. Try again.");
    } catch {
      setSignOutError("Could not sign out. Try again.");
    }
    setSignOutBusy(false);
    void errorHaptic();
  }

  const error = selection.error ?? signOutError;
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
          accessibilityState={{ busy: signOutBusy }}
          disabled={busy}
          icon="account"
          tone="destructive"
          title="Sign out"
          onPress={() => void leave()}
        />
      </RowGroup>
      {error ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
          {error}
        </BodyText>
      ) : null}
    </BottomDrawer>
  );
}
