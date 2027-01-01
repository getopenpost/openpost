import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshControl, SectionList, View } from "react-native";
import { useCallback, useMemo, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SwipeAction } from "@/components/swipe-action";

import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { useTabBarSpace } from "@/components/tabs/tab-shell";
import { BodyText, Button, EmptyState, SectionHeader } from "@/components/ui";
import { openAccountSettings } from "@/lib/account-settings";
import { api, errorMessage } from "@/lib/api/client";
import { canRetryFailed } from "@/lib/failed-destinations";
import { dayKey, dayTitle, formatDateTime, platformLabel } from "@/lib/format";
import { errorHaptic, selectionHaptic, successHaptic } from "@/lib/haptics";
import { invalidatePublicationData } from "@/lib/query-cache";
import { initialQueryBoundaryPending } from "@/lib/query-loading";
import { currentWorkspaceId, usePublications, type PublicationListItem } from "@/lib/queries";
import { getWorkspaceId } from "@/lib/api/token-store";
import {
  captureWorkspaceQueryScope,
  queryActorScopeIsCurrent,
  requireCurrentQuerySession,
  workspaceQueryScopeIsCurrent,
  type WorkspaceQueryScope,
} from "@/lib/query-session";
import { UndoBar } from "@/components/undo-bar";
import { POST_CARD_GAP, PostCard } from "@/components/posts/post-card";
import { openComposer } from "@/lib/open-composer";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

type PublicationMutationRequest = {
  publicationId: string;
  scope: WorkspaceQueryScope;
};

type DismissMutationRequest = PublicationMutationRequest & {
  publication: PublicationListItem;
};

type DismissedPublication = {
  publication: PublicationListItem;
  scope: WorkspaceQueryScope;
};

type QueueSection = { key: string; title: string; data: PublicationListItem[] };

/** Scheduled posts arrive in time order, so each new day starts the next section. */
function daySections(scheduled: readonly PublicationListItem[]): QueueSection[] {
  const sections: QueueSection[] = [];
  for (const publication of scheduled) {
    const date = publication.scheduled_at ? new Date(publication.scheduled_at) : null;
    const key = date ? dayKey(date) : "undated";
    const last = sections.at(-1);
    if (last?.key === key) last.data.push(publication);
    else sections.push({ key, title: date ? dayTitle(date) : "No date", data: [publication] });
  }
  return sections;
}

export default function QueueScreen({
  canEdit,
  onOpen,
}: {
  canEdit: boolean;
  onOpen: (post: PublicationListItem) => void;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const barSpace = useTabBarSpace();
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<DismissedPublication | null>(null);

  const scheduled = usePublications("scheduled");
  const failed = usePublications("failed");

  function mutationRequest(publicationId: string): PublicationMutationRequest {
    return {
      publicationId,
      scope: captureWorkspaceQueryScope(currentWorkspaceId()),
    };
  }

  function scopeIsCurrent(scope: WorkspaceQueryScope): boolean {
    return workspaceQueryScopeIsCurrent(scope, getWorkspaceId());
  }

  function invalidate(
    { publicationId, scope }: PublicationMutationRequest,
    activities: readonly ("scheduled" | "failed")[],
    calendar = false,
  ): void {
    if (!queryActorScopeIsCurrent(scope)) return;
    void invalidatePublicationData(queryClient, {
      workspaceId: scope.workspaceId,
      publicationId,
      activities,
      calendar,
    });
  }

  const retryFailed = useMutation({
    mutationFn: async ({ publicationId, scope }: PublicationMutationRequest) => {
      requireCurrentQuerySession(scope);
      const { error, response } = await api().POST("/publications/{id}/retry-failed", {
        params: { path: { id: publicationId } },
      });
      if (error) throw new Error(errorMessage(response, "Retry failed", error));
    },
    onSuccess: (_, request) => {
      if (scopeIsCurrent(request.scope)) void successHaptic();
      invalidate(request, ["failed", "scheduled"], true);
    },
    onError: (err, request) => {
      if (scopeIsCurrent(request.scope)) {
        setActionError(err.message);
        void errorHaptic();
      }
      invalidate(request, ["failed", "scheduled"], true);
    },
  });

  const dismissFailed = useMutation({
    mutationFn: async ({ publicationId, scope }: DismissMutationRequest) => {
      requireCurrentQuerySession(scope);
      const { error, response } = await api().POST("/publications/{id}/failure-dismissal", {
        params: { path: { id: publicationId } },
      });
      if (error) throw new Error(errorMessage(response, "Could not dismiss failed post", error));
    },
    onSuccess: (_, request) => {
      if (scopeIsCurrent(request.scope)) {
        setDismissed({
          publication: request.publication,
          scope: request.scope,
        });
        setActionError(null);
        void selectionHaptic();
      }
      invalidate(request, ["failed"]);
    },
    onError: (err, request) => {
      if (scopeIsCurrent(request.scope)) {
        setActionError(err.message);
        void errorHaptic();
      }
      invalidate(request, ["failed"]);
    },
  });

  const restoreFailed = useMutation({
    mutationFn: async ({ publicationId, scope }: PublicationMutationRequest) => {
      requireCurrentQuerySession(scope);
      const { error, response } = await api().DELETE("/publications/{id}/failure-dismissal", {
        params: { path: { id: publicationId } },
      });
      if (error) throw new Error(errorMessage(response, "Could not restore failed post", error));
    },
    onSuccess: (_, request) => {
      if (scopeIsCurrent(request.scope)) {
        setDismissed(null);
        void successHaptic();
      }
      invalidate(request, ["failed"]);
    },
    onError: (err, request) => {
      if (scopeIsCurrent(request.scope)) {
        setActionError(err.message);
        void errorHaptic();
      }
      invalidate(request, ["failed"]);
    },
  });

  const insets = useSafeAreaInsets();
  const clearDismissed = useCallback(() => setDismissed(null), []);
  const pullRefresh = usePullRefresh(scheduled, failed);
  const hasScheduledData = scheduled.data !== undefined;
  const hasFailedData = failed.data !== undefined;
  const offline = scheduled.fetchStatus === "paused" || failed.fetchStatus === "paused";
  const coldPending = initialQueryBoundaryPending([
    {
      hasData: hasScheduledData,
      isError: scheduled.isError,
      isPending: scheduled.isPending,
    },
    {
      hasData: hasFailedData,
      isError: failed.isError,
      isPending: failed.isPending,
    },
  ]);

  const sections = useMemo(() => {
    const days = daySections(scheduled.data ?? []);
    return failed.data?.length
      ? [{ key: "failed", title: "Failed", data: failed.data }, ...days]
      : days;
  }, [failed.data, scheduled.data]);

  const firstSection = sections[0]?.key;

  async function reconnect(publication: PublicationListItem, accountId: string) {
    setActionError(null);
    try {
      await openAccountSettings(accountId, publication.workspace_id);
    } catch {
      setActionError("Could not open account settings. Try again.");
      return;
    }
    void failed.refetch();
  }

  return (
    <>
      <SectionList
        sections={coldPending ? [] : sections}
        keyExtractor={(publication) => publication.id}
        stickySectionHeadersEnabled={false}
        initialNumToRender={10}
        contentInsetAdjustmentBehavior="automatic"
        renderSectionHeader={({ section }) => (
          <View style={{ paddingTop: section.key === firstSection ? spacing.small : 24 }}>
            <SectionHeader label={section.title} />
          </View>
        )}
        renderItem={({ item, section }) =>
          section.key === "failed" ? (
            <FailedPost
              publication={item}
              onOpen={onOpen}
              onReconnect={(accountId) => void reconnect(item, accountId)}
              canEdit={canEdit}
              dismissing={
                dismissFailed.isPending && dismissFailed.variables?.publicationId === item.id
              }
              onRetry={() => retryFailed.mutate(mutationRequest(item.id))}
              onDismiss={() =>
                dismissFailed.mutate({ ...mutationRequest(item.id), publication: item })
              }
              pending={retryFailed.isPending && retryFailed.variables?.publicationId === item.id}
            />
          ) : (
            <PostCard post={item} at={item.scheduled_at} onPress={onOpen} />
          )
        }
        ItemSeparatorComponent={Gap}
        ListHeaderComponent={
          <View>
            <DelayedQueryPlaceholder pending={coldPending} shape="list" offline={offline} />
            {actionError ? <QueryNotice message={actionError} /> : null}
            {!coldPending && offline ? (
              <QueryNotice message="You are offline. The queue may be out of date." offline />
            ) : null}
            {!coldPending && failed.isError ? (
              <QueryError query={failed} label="failed posts" hasData={hasFailedData} />
            ) : null}
            {!coldPending && scheduled.isError ? (
              <QueryError query={scheduled} label="scheduled posts" hasData={hasScheduledData} />
            ) : null}
          </View>
        }
        ListFooterComponent={
          !coldPending && scheduled.data?.length === 0 ? (
            <EmptyState
              iconRole="queue"
              title="Nothing scheduled"
              action={
                canEdit
                  ? {
                      label: "Write",
                      icon: "compose",
                      onPress: () => openComposer(),
                    }
                  : undefined
              }
            />
          ) : null
        }
        contentContainerStyle={{
          paddingHorizontal: spacing.large,
          paddingBottom: spacing.large + barSpace,
        }}
        refreshControl={<RefreshControl {...pullRefresh} tintColor={colors.onSurfaceVariant} />}
      />
      {canEdit && dismissed && scopeIsCurrent(dismissed.scope) ? (
        <View
          style={{
            bottom: insets.bottom + barSpace + spacing.small,
            end: spacing.large,
            position: "absolute",
            start: spacing.large,
          }}
        >
          <UndoBar
            key={dismissed.publication.id}
            message="Failed post dismissed"
            disabled={restoreFailed.isPending}
            onUndo={() =>
              restoreFailed.mutate({
                publicationId: dismissed.publication.id,
                scope: dismissed.scope,
              })
            }
            onExpire={clearDismissed}
          />
        </View>
      ) : null}
    </>
  );
}

function QueryError({
  query,
  label,
  hasData,
}: {
  query: { error: unknown; refetch: () => unknown };
  label: string;
  hasData: boolean;
}) {
  const message =
    query.error instanceof Error ? query.error.message : "Check your connection and try again.";
  return hasData ? (
    <QueryNotice message={`Could not refresh ${label}.`} retry={() => void query.refetch()} />
  ) : (
    <InitialQueryError
      title={`Could not load ${label}`}
      message={message}
      retry={() => void query.refetch()}
    />
  );
}

function FailedPost({
  publication,
  onOpen,
  onReconnect,
  onRetry,
  canEdit,
  dismissing,
  onDismiss,
  pending,
}: {
  publication: PublicationListItem;
  canEdit: boolean;
  dismissing: boolean;
  onOpen: (post: PublicationListItem) => void;
  onReconnect: (accountId: string) => void;
  onRetry: () => void;
  onDismiss: () => void;
  pending: boolean;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const failed = (publication.renditions ?? []).filter(({ status }) => status === "failed");
  const lostAccess = failed.find(({ error_action }) => error_action === "reconnect");
  return (
    <SwipeAction
      edge="start"
      tone="success"
      label="Dismiss"
      enabled={canEdit && !pending && !dismissing}
      onAction={onDismiss}
    >
      <PostCard
        post={publication}
        detail={formatDateTime(publication.scheduled_at ?? publication.updated_at)}
        onPress={onOpen}
        showStatus={false}
      >
        {failed.length ? (
          <View style={{ gap: spacing.small }}>
            {failed.map(({ id, platform, error_message }) => (
              <BodyText key={id} style={{ color: colors.error }}>
                {failureReason(platform, error_message)}
              </BodyText>
            ))}
          </View>
        ) : null}
        {canEdit ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.small }}>
            {lostAccess ? (
              <Button
                title="Reconnect"
                accessibilityHint="Opens account settings in the browser"
                intent="ordinary"
                onPress={() => onReconnect(lostAccess.social_account_id)}
                disabled={dismissing}
              />
            ) : null}
            {canRetryFailed(publication) ? (
              <Button
                title="Retry"
                intent="ordinary"
                onPress={onRetry}
                disabled={pending || dismissing}
                loading={pending}
              />
            ) : lostAccess ? null : (
              <Button
                title="Review"
                intent="ordinary"
                onPress={() => onOpen(publication)}
                disabled={dismissing}
              />
            )}
            <Button
              title="Dismiss"
              intent="quiet"
              onPress={onDismiss}
              disabled={pending}
              loading={dismissing}
            />
          </View>
        ) : null}
      </PostCard>
    </SwipeAction>
  );
}

/** Many reasons already start with the network's name. */
function failureReason(platform: string, message?: string): string {
  const reason = message || "Post failed";
  const network = platform ? platformLabel(platform) : "";
  return !network || reason.startsWith(network) ? reason : `${network}: ${reason}`;
}

function Gap() {
  return <View style={{ height: POST_CARD_GAP }} />;
}
