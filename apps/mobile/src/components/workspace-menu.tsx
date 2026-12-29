import { type Href, router } from "expo-router";
import { useState } from "react";
import { Linking } from "react-native";
import { BottomDrawer } from "@/components/bottom-drawer";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { BodyText } from "@/components/ui";
import { getWorkspaceId } from "@/lib/api/token-store";
import { getServer } from "@/lib/server";
import { signOut } from "@/lib/auth";
import { errorHaptic } from "@/lib/haptics";
import { useNativeTheme } from "@/theme";

export function WorkspaceMenu({
  onClose,
  workspaces,
}: {
  onClose: () => void;
  workspaces: { id: string; name?: string | null }[];
}) {
  const { colors } = useNativeTheme().manifest;
  const [signOutBusy, setSignOutBusy] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const server = getServer();
  const activeWorkspace = workspaces.find((workspace) => workspace.id === getWorkspaceId());

  function open(href: Href) {
    onClose();
    router.push(href);
  }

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

  return (
    <BottomDrawer compact onDismiss={onClose} open title="Workspace">
      <RowGroup>
        <PressableRow
          icon="sparkles"
          title="Write with AI"
          detail="Turn an idea into four posts"
          onPress={() => open("/ideate")}
        />
        {workspaces.length > 1 ? (
          <PressableRow
            icon="workspace"
            title="Switch workspace"
            detail={activeWorkspace?.name ?? "Choose another workspace"}
            onPress={() => open({ pathname: "/onboarding/workspace", params: { mode: "switch" } })}
          />
        ) : null}
        <PressableRow
          icon="settings"
          title="Appearance"
          detail="Light or dark mode"
          onPress={() => open("/appearance")}
        />
        <PressableRow
          icon="info"
          title="Privacy"
          detail="App analytics choices"
          onPress={() => open("/privacy")}
        />
        {server && !server.isHosted ? (
          <PressableRow
            icon="edit"
            title="Proxy headers"
            detail="Access your self-hosted server"
            onPress={() => open("/proxy-headers")}
          />
        ) : null}
        {server ? (
          <PressableRow
            accessibilityRole="link"
            icon="link"
            tone="link"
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
          disabled={signOutBusy}
          icon="account"
          tone="destructive"
          title="Sign out"
          onPress={() => void leave()}
        />
      </RowGroup>
      {signOutError ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
          {signOutError}
        </BodyText>
      ) : null}
    </BottomDrawer>
  );
}
