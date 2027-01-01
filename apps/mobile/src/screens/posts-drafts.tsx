import { router } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { FlatList, RefreshControl, View } from "react-native";
import { useShareIntentContext } from "expo-share-intent";

import { usePendingAction } from "@/lib/use-pending-action";
import { BottomDrawer } from "@/components/bottom-drawer";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { POST_CARD_GAP, PostCard } from "@/components/posts/post-card";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { useTabBarSpace } from "@/components/tabs/tab-shell";
import { EmptyState } from "@/components/ui";
import { useUnsavedPosts } from "@/lib/composer/use-unsaved-posts";
import { useCreateDraft } from "@/lib/create-draft";
import { relativeTime } from "@/lib/format";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { openComposer } from "@/lib/open-composer";
import { sendScratchpadEntry, sharedSource } from "@/lib/scratchpad";
import { stashSharedFiles } from "@/lib/share";
import {
  currentWorkspaceId,
  prefetchPublicationEditor,
  usePublications,
  useWorkspaces,
  type PublicationListItem,
} from "@/lib/queries";
import { getWorkspaceId } from "@/lib/api/token-store";
import { captureWorkspaceQueryScope, workspaceQueryScopeIsCurrent } from "@/lib/query-session";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

export default function DraftsScreen({
  canEdit,
  onOpen,
}: {
  canEdit: boolean;
  onOpen: (post: PublicationListItem) => void;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const barSpace = useTabBarSpace();
  const queryClient = useQueryClient();
  const [shareError, setShareError] = useState<string | null>(null);
  const drafts = usePublications("draft");
  const pullRefresh = usePullRefresh(drafts);
  const workspaces = useWorkspaces();
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext();
  const handledShare = useRef(false);
  const { pending, run } = usePendingAction();
  const sharedText = [shareIntent.text?.trim(), shareIntent.webUrl?.trim()]
    .filter(Boolean)
    .join("\n\n");
  const shareChoice =
    hasShareIntent &&
    canEdit &&
    Boolean(workspaces.data?.length) &&
    !shareIntent.files?.length &&
    Boolean(sharedText);

  const createDraft = useCreateDraft();

  async function makeSharedDraft() {
    const scope = captureWorkspaceQueryScope(currentWorkspaceId());
    resetShareIntent();
    setShareError(null);
    try {
      const { publication: draft } = await createDraft.mutateAsync({
        scope,
        text: sharedText,
      });
      if (!workspaceQueryScopeIsCurrent(scope, getWorkspaceId())) return;
      void successHaptic();
      void prefetchPublicationEditor(queryClient, scope.workspaceId, draft.id);
      router.push({
        pathname: "/publications/[id]/edit",
        params: { id: draft.id, celebrate: "1" },
      });
    } catch {
      if (!workspaceQueryScopeIsCurrent(scope, getWorkspaceId())) return;
      setShareError("Could not create a draft from the shared content");
      void errorHaptic();
    }
  }

  const importSharedFiles = useEffectEvent(() => {
    stashSharedFiles(shareIntent.files ?? []);
    void run(makeSharedDraft);
  });
  const busy = pending || createDraft.isPending;
  useEffect(() => {
    if (!hasShareIntent) {
      handledShare.current = false;
      return;
    }
    if (handledShare.current || !canEdit || !workspaces.data?.length || busy || shareChoice) return;
    handledShare.current = true;
    importSharedFiles();
  }, [hasShareIntent, canEdit, workspaces.data, busy, shareChoice]);

  // The server pages drafts by creation; the row says when each was last edited.
  const list = useMemo(
    () => [...(drafts.data ?? [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
    [drafts.data],
  );
  const unsaved = useUnsavedPosts(list);
  const hasDraftData = drafts.data !== undefined;

  const header = (
    <View>
      {shareError ? <QueryNotice message={shareError} /> : null}
      <DelayedQueryPlaceholder
        pending={!hasDraftData && drafts.isPending}
        shape="list"
        offline={drafts.fetchStatus === "paused"}
      />
      {drafts.isError && !hasDraftData ? (
        <InitialQueryError
          title="Could not load drafts"
          message={
            drafts.error instanceof Error
              ? drafts.error.message
              : "Check your connection and try again."
          }
          retry={() => void drafts.refetch()}
        />
      ) : null}
      {drafts.isError && hasDraftData ? (
        <QueryNotice message="Could not refresh drafts." retry={() => void drafts.refetch()} />
      ) : null}
      {hasDraftData && drafts.fetchStatus === "paused" ? (
        <QueryNotice message="You are offline. Drafts may be out of date." offline />
      ) : null}
    </View>
  );

  return (
    <>
      <FlatList
        data={list}
        keyExtractor={(draft) => draft.id}
        renderItem={({ item }) => (
          <PostCard
            post={item}
            showStatus={false}
            detail={
              unsaved.has(item.id) ? "Unsaved changes" : `Edited ${relativeTime(item.updated_at)}`
            }
            onPress={onOpen}
          />
        )}
        initialNumToRender={8}
        contentInsetAdjustmentBehavior="automatic"
        ItemSeparatorComponent={Gap}
        ListHeaderComponent={header}
        ListEmptyComponent={
          hasDraftData ? (
            <EmptyState
              title="No drafts"
              action={
                canEdit
                  ? { label: "Write", icon: "compose", onPress: () => openComposer() }
                  : undefined
              }
            />
          ) : null
        }
        contentContainerStyle={{
          paddingBottom: spacing.large + barSpace,
          paddingHorizontal: spacing.large,
        }}
        refreshControl={<RefreshControl {...pullRefresh} tintColor={colors.onSurfaceVariant} />}
      />
      {shareChoice ? (
        <BottomDrawer compact open title="Save shared content" onDismiss={resetShareIntent}>
          <RowGroup>
            <PressableRow
              title="Create draft"
              icon="drafts"
              disabled={busy}
              onPress={() => {
                void run(makeSharedDraft);
              }}
            />
            <PressableRow
              title="Open in Ideas"
              detail="Keep the source separate from your writing."
              disabled={busy}
              onPress={() => {
                const source = sharedSource(shareIntent.text ?? "", shareIntent.webUrl ?? "");
                const entry = sendScratchpadEntry(currentWorkspaceId(), source);
                resetShareIntent();
                router.push({ pathname: "/scratchpad", params: { entry } });
              }}
            />
          </RowGroup>
        </BottomDrawer>
      ) : null}
    </>
  );
}

function Gap() {
  return <View style={{ height: POST_CARD_GAP }} />;
}
