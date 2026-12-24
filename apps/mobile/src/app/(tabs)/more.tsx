import { router } from "expo-router";
import { ScrollView } from "react-native";
import { Screen, Button } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace-header";
import { useWorkspaceCapabilities } from "@/lib/queries";
import { useNativeTheme } from "@/theme";
export default function MoreScreen() {
  const canEdit = useWorkspaceCapabilities()?.can_edit;
  const { spacing } = useNativeTheme().manifest;
  return (
    <Screen>
      <WorkspaceHeader />
      <ScrollView contentContainerStyle={{ padding: spacing.large, gap: 12 }}>
        {canEdit ? (
          <Button
            title="Ideas"
            icon="drafts"
            intent="ordinary"
            onPress={() => router.push("/scratchpad")}
          />
        ) : null}
        <Button
          title="Analytics"
          icon="analytics"
          intent="ordinary"
          onPress={() => router.push("/analytics")}
        />
        <Button title="Links" icon="link" intent="ordinary" onPress={() => router.push("/links")} />
        <Button
          title="Media"
          icon="gallery"
          intent="ordinary"
          onPress={() => router.push("/media")}
        />
        <Button
          title="Video Projects"
          icon="videoProjects"
          intent="ordinary"
          onPress={() => router.push("/projects")}
        />
        <Button
          title="Write with AI"
          icon="sparkles"
          intent="ordinary"
          onPress={() => router.push("/ideate")}
        />
        <Button
          title="Appearance"
          icon="settings"
          intent="ordinary"
          onPress={() => router.push("/appearance")}
        />
        <Button
          title="Privacy"
          icon="account"
          intent="ordinary"
          onPress={() => router.push("/privacy")}
        />
      </ScrollView>
    </Screen>
  );
}
