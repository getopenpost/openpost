import { router } from "expo-router";
import { Linking, ScrollView } from "react-native";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { Screen } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace-header";
import { useWorkspaceCapabilities } from "@/lib/queries";
import { getServer } from "@/lib/server";
import { useNativeTheme } from "@/theme";

export default function MoreScreen() {
  const canEdit = useWorkspaceCapabilities()?.can_edit;
  const server = getServer();
  const { spacing } = useNativeTheme().manifest;
  return (
    <Screen>
      <WorkspaceHeader />
      <ScrollView contentContainerStyle={{ padding: spacing.large, gap: spacing.extraLarge }}>
        <RowGroup title="Content">
          {canEdit ? (
            <PressableRow
              chevron
              icon="drafts"
              title="Ideas"
              onPress={() => router.push("/scratchpad")}
            />
          ) : null}
          <PressableRow
            chevron
            icon="sparkles"
            title="Write with AI"
            onPress={() => router.push("/ideate")}
          />
          <PressableRow
            chevron
            icon="gallery"
            title="Media"
            onPress={() => router.push("/media")}
          />
          <PressableRow
            chevron
            icon="videoProjects"
            title="Video projects"
            onPress={() => router.push("/projects")}
          />
          <PressableRow chevron icon="link" title="Links" onPress={() => router.push("/links")} />
        </RowGroup>
        <RowGroup title="Insights">
          <PressableRow
            chevron
            icon="analytics"
            title="Analytics"
            onPress={() => router.push("/analytics")}
          />
        </RowGroup>
        <RowGroup title="App">
          <PressableRow
            chevron
            icon="settings"
            title="Appearance"
            onPress={() => router.push("/appearance")}
          />
          <PressableRow
            chevron
            icon="info"
            title="Privacy"
            onPress={() => router.push("/privacy")}
          />
          <PressableRow
            accessibilityRole="link"
            icon="help"
            title="Help"
            onPress={() => void Linking.openURL("https://openpo.st/docs")}
          />
          {server && !server.isHosted ? (
            <PressableRow
              chevron
              icon="link"
              title="Proxy headers"
              onPress={() => router.push("/proxy-headers")}
            />
          ) : null}
        </RowGroup>
      </ScrollView>
    </Screen>
  );
}
