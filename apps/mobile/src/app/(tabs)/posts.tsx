import { View } from "react-native";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useShareIntentContext } from "expo-share-intent";
import DraftsScreen from "@/screens/posts-drafts";
import CalendarScreen from "@/screens/posts-calendar";
import QueueScreen from "@/screens/posts-queue";
import { Screen, IconButton } from "@/components/ui";
import { WorkspaceHeader } from "@/components/workspace-header";
import { useNativeTheme } from "@/theme";
import { Segments } from "@/components/segments";
import { useRememberedView } from "@/lib/use-remembered-view";
import { useWorkspaceCapabilities, useWorkspaceId } from "@/lib/queries";

const POSTS_VIEWS = ["drafts", "calendar", "queue"] as const;
type PostsView = (typeof POSTS_VIEWS)[number];
function isPostsView(value: unknown): value is PostsView {
  return (POSTS_VIEWS as readonly string[]).includes(value as string);
}
export default function PostsScreen() {
  const params = useLocalSearchParams<{ view?: string; compose?: string }>();
  const workspaceId = useWorkspaceId();
  const { hasShareIntent } = useShareIntentContext();
  const { value: remembered, select: rememberView } = useRememberedView({
    allowedValues: POSTS_VIEWS,
    key: `posts-view-${workspaceId ?? "default"}`,
  });
  const view = hasShareIntent ? "drafts" : isPostsView(params.view) ? params.view : remembered;
  const { spacing } = useNativeTheme().manifest;
  const canEdit = Boolean(useWorkspaceCapabilities()?.can_edit);
  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />
      <WorkspaceHeader>
        {view === "calendar" && canEdit ? (
          <IconButton
            label="Write a post"
            role="add"
            onPress={() => router.setParams({ view: "drafts", compose: "1" })}
          />
        ) : null}
      </WorkspaceHeader>
      <View
        style={{
          paddingHorizontal: spacing.large,
          paddingVertical: spacing.small,
        }}
      >
        <Segments
          values={[
            { value: "drafts", label: "Drafts" },
            { value: "calendar", label: "Calendar" },
            { value: "queue", label: "Queue" },
          ]}
          selected={view}
          onSelect={(value) => {
            rememberView(value);
            router.setParams({ view: value, compose: undefined });
          }}
        />
      </View>
      {view === "calendar" ? (
        <CalendarScreen canEdit={canEdit} />
      ) : view === "queue" ? (
        <QueueScreen canEdit={canEdit} />
      ) : (
        <DraftsScreen key={workspaceId} canEdit={canEdit} compose={params.compose === "1"} />
      )}
    </Screen>
  );
}
