import { PressableRow, RowGroup } from "@/components/pressable-row";
import * as WebBrowser from "expo-web-browser";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useRef } from "react";
import { ActivityIndicator } from "react-native";

import { WorkspaceAvatar } from "@/components/account-avatar";
import { OnboardingStep } from "@/components/onboarding/step";
import { Button } from "@/components/ui";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { getWorkspaceId } from "@/lib/api/token-store";
import { workspaceEmptyState } from "@/lib/first-use";
import { useWorkspaces } from "@/lib/queries";
import { getServer } from "@/lib/server";
import { useWorkspaceSwitch } from "@/lib/use-workspace-switch";
import { automaticWorkspaceSelectionId } from "@/lib/workspace-selection";
import { useNativeTheme } from "@/theme";

export default function WorkspaceScreen() {
  const theme = useNativeTheme();
  const { colors } = theme.manifest;
  const { from, mode } = useLocalSearchParams<{
    from?: string;
    mode?: string;
  }>();
  const switching = mode === "switch";
  const { selection, switchTo: finish } = useWorkspaceSwitch();
  const automaticAttempted = useRef<string | null>(null);
  const server = getServer();
  const emptyState = server ? workspaceEmptyState(server.baseUrl) : null;

  const workspaces = useWorkspaces();

  const list = useMemo(() => workspaces.data ?? [], [workspaces.data]);
  const hasData = workspaces.data !== undefined;

  useEffect(() => {
    if (switching || selection.selected || list.length === 0) return;
    const automatic = automaticWorkspaceSelectionId(
      list,
      getWorkspaceId(),
      switching,
      automaticAttempted.current,
    );
    if (!automatic) return;
    automaticAttempted.current = automatic;
    void finish(automatic);
  }, [finish, list, selection.selected, switching]);

  const empty = hasData && list.length === 0;

  return (
    <OnboardingStep
      title={empty ? "No workspace yet" : "Choose a workspace"}
      detail={
        empty
          ? "Create one in the web app, then come back."
          : "Each has its own posts and accounts."
      }
      footer={
        switching ? (
          <Button
            title="Cancel"
            intent="quiet"
            onPress={() =>
              from === "destination" ? router.replace("/onboarding/destination") : router.back()
            }
          />
        ) : (
          <Button
            title={emptyState?.actions[2].label ?? "Back to sign in"}
            intent="quiet"
            onPress={() => router.replace(emptyState?.actions[2].route ?? "/onboarding/login")}
          />
        )
      }
    >
      <Stack.Screen options={{ headerShown: false }} />
      <DelayedQueryPlaceholder
        pending={!hasData && workspaces.isPending}
        shape="list"
        offline={workspaces.fetchStatus === "paused"}
      />
      {workspaces.isError && !hasData ? (
        <InitialQueryError
          title="Could not load workspaces"
          message={workspaces.error instanceof Error ? workspaces.error.message : "Failed to load"}
          retry={() => void workspaces.refetch()}
        />
      ) : null}
      {workspaces.isError && hasData ? (
        <QueryNotice
          message="Could not refresh workspaces. The current list remains visible."
          retry={() => void workspaces.refetch()}
        />
      ) : null}
      {hasData && workspaces.fetchStatus === "paused" ? (
        <QueryNotice
          message="You are offline. The current workspace list remains visible."
          offline
        />
      ) : null}
      {selection.error && selection.retryWorkspaceId ? (
        <QueryNotice
          message={selection.error}
          retry={() => {
            const retryWorkspaceId = selection.retryWorkspaceId;
            if (retryWorkspaceId) void finish(retryWorkspaceId);
          }}
        />
      ) : null}

      {empty && emptyState ? (
        <>
          <Button
            title={emptyState.actions[0].label}
            intent="focal"
            accessibilityRole="link"
            onPress={() => void WebBrowser.openBrowserAsync(emptyState.actions[0].url)}
          />
          <Button
            title={emptyState.actions[1].label}
            intent="ordinary"
            loading={workspaces.isFetching}
            onPress={() => void workspaces.refetch()}
          />
        </>
      ) : null}

      {list.length > 1 || (switching && list.length > 0) ? (
        <RowGroup>
          {list.map((workspace) => (
            <PressableRow
              key={workspace.id}
              chevron
              title={workspace.name}
              accessibilityState={{
                busy: selection.selected === workspace.id,
              }}
              disabled={selection.selected !== null}
              haptic="selection"
              onPress={() => void finish(workspace.id)}
              leading={
                <WorkspaceAvatar
                  name={workspace.name}
                  avatarUrl={workspace.avatar_url}
                  color={workspace.color}
                  size={34}
                />
              }
              trailing={
                selection.selected === workspace.id ? (
                  <ActivityIndicator color={colors.primary} />
                ) : undefined
              }
            />
          ))}
        </RowGroup>
      ) : null}
    </OnboardingStep>
  );
}
