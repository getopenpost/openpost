import { useCallback, useState } from "react";
import { View } from "react-native";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useShareIntentContext } from "expo-share-intent";
import { useQueryClient } from "@tanstack/react-query";
import { PostSearch } from "@/components/posts/post-search";
import { RoundButton } from "@/components/round-button";
import DraftsScreen from "@/screens/posts-drafts";
import CalendarScreen from "@/screens/posts-calendar";
import QueueScreen from "@/screens/posts-queue";
import { Screen } from "@/components/ui";
import { PageHeader } from "@/components/page-header";
import { useNativeTheme } from "@/theme";
import { Segments } from "@/components/segments";
import { useRememberedView } from "@/lib/use-remembered-view";
import {
  currentWorkspaceId,
  prefetchPublicationEditor,
  useWorkspaceCapabilities,
  useWorkspaceId,
  type PublicationListItem,
} from "@/lib/queries";

const POSTS_VIEWS = ["calendar", "drafts", "queue"] as const;
type PostsView = (typeof POSTS_VIEWS)[number];
function isPostsView(value: unknown): value is PostsView {
  return (POSTS_VIEWS as readonly string[]).includes(value as string);
}
export default function PostsScreen() {
  const params = useLocalSearchParams<{ view?: string }>();
  const workspaceId = useWorkspaceId();
  const queryClient = useQueryClient();
  const { hasShareIntent } = useShareIntentContext();
  const { value: remembered, select: rememberView } = useRememberedView({
    allowedValues: POSTS_VIEWS,
    key: `posts-view-${workspaceId ?? "default"}`,
  });
  const view = hasShareIntent ? "drafts" : isPostsView(params.view) ? params.view : remembered;
  const { spacing } = useNativeTheme().manifest;
  const canEdit = Boolean(useWorkspaceCapabilities()?.can_edit);
  const [sheet, setSheet] = useState<"month" | "search" | null>(null);
  const closeSheet = useCallback(() => setSheet(null), []);

  const openPost = useCallback(
    ({ id, status }: PublicationListItem) => {
      const edits = canEdit && status === "draft";
      if (edits) void prefetchPublicationEditor(queryClient, currentWorkspaceId(), id);
      router.push({
        pathname: edits ? "/publications/[id]/edit" : "/publications/[id]",
        params: { id },
      });
    },
    [canEdit, queryClient],
  );

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false }} />
      <PageHeader
        title="Posts"
        actions={
          <>
            {view === "calendar" ? (
              <RoundButton icon="calendar" label="Go to a day" onPress={() => setSheet("month")} />
            ) : null}
            <RoundButton icon="search" label="Search posts" onPress={() => setSheet("search")} />
          </>
        }
      />
      <View style={{ paddingBottom: spacing.medium, paddingHorizontal: spacing.large }}>
        <Segments
          values={[
            { value: "calendar", label: "Calendar" },
            { value: "drafts", label: "Drafts" },
            { value: "queue", label: "Queue" },
          ]}
          selected={view}
          onSelect={(value) => {
            rememberView(value);
            router.setParams({ view: value });
          }}
        />
      </View>
      {view === "calendar" ? (
        <CalendarScreen
          key={workspaceId}
          canEdit={canEdit}
          monthOpen={sheet === "month"}
          onMonthDismiss={closeSheet}
          onOpen={openPost}
        />
      ) : view === "queue" ? (
        <QueueScreen canEdit={canEdit} onOpen={openPost} />
      ) : (
        <DraftsScreen key={workspaceId} canEdit={canEdit} onOpen={openPost} />
      )}
      {sheet === "search" ? (
        <PostSearch
          onDismiss={closeSheet}
          onOpen={(post) => {
            closeSheet();
            openPost(post);
          }}
        />
      ) : null}
    </Screen>
  );
}
