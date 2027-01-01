import { NativeText as Text } from "@/components/native-text";
import { router } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useState } from "react";
import { SwipeAction } from "@/components/swipe-action";

import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { BodyText, Button, ContentSection, EmptyState, StatusBadge } from "@/components/ui";
import { api, errorMessage } from "@/lib/api/client";
import { canRetryFailed } from "@/lib/failed-destinations";
import { formatDateTime, platformLabel, relativeTime } from "@/lib/format";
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
import { PressableSurface } from "@/components/pressable-row";
import { PublicationRow } from "@/components/publication-row";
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

export default function QueueScreen({ canEdit }: { canEdit: boolean }) {
  const theme = useNativeTheme();
  const { colors, shape, spacing, typography } = theme.manifest;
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
      if (error) throw new Error(await errorMessage(response, "Retry failed"));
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
      if (error) throw new Error(await errorMessage(response, "Could not dismiss failed post"));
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
      if (error) throw new Error(await errorMessage(response, "Could not restore failed post"));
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

  const refreshing = scheduled.isRefetching || failed.isRefetching;
  const hasScheduledData = scheduled.data !== undefined;
  const hasFailedData = failed.data !== undefined;
  const failedCount = failed.data?.length ?? 0;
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

  function refresh() {
    void scheduled.refetch();
    void failed.refetch();
  }

  return (
    <>
      <ScrollView
        contentContainerStyle={{
          gap: spacing.large,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.doubleExtraLarge + spacing.small,
        }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor={colors.onSurfaceVariant}
          />
        }
      >
        <DelayedQueryPlaceholder pending={coldPending} shape="list" offline={offline} />
        {actionError ? (
          <BodyText
            accessibilityRole="alert"
            style={{ color: colors.error, marginBottom: spacing.small }}
          >
            {actionError}
          </BodyText>
        ) : null}

        {!coldPending && offline ? (
          <QueryNotice message="You are offline. The queue may be out of date." offline />
        ) : null}
        {!coldPending && (failedCount > 0 || failed.isError) ? (
          <Section title="Failed" count={failedCount}>
            {failed.isError ? (
              <QueryError query={failed} label="failed posts" hasData={hasFailedData} />
            ) : null}
            {(failed.data ?? []).map((publication) => (
              <FailedCard
                key={publication.id}
                publication={publication}
                canEdit={canEdit}
                dismissing={
                  dismissFailed.isPending &&
                  dismissFailed.variables?.publicationId === publication.id
                }
                onRetry={() => retryFailed.mutate(mutationRequest(publication.id))}
                onDismiss={() =>
                  dismissFailed.mutate({
                    ...mutationRequest(publication.id),
                    publication,
                  })
                }
                pending={
                  retryFailed.isPending && retryFailed.variables?.publicationId === publication.id
                }
              />
            ))}
          </Section>
        ) : null}

        {!coldPending ? (
          <Section title="Upcoming" count={scheduled.data?.length ?? 0}>
            {scheduled.isError ? (
              <QueryError query={scheduled} label="scheduled posts" hasData={hasScheduledData} />
            ) : null}
            {(scheduled.data ?? []).map((publication) => (
              <QueueRow key={publication.id} publication={publication} />
            ))}
            {(scheduled.data?.length ?? 0) === 0 && hasScheduledData ? (
              <EmptyState
                iconRole="queue"
                title="Nothing scheduled yet"
                action={
                  canEdit
                    ? {
                        label: "New post",
                        icon: "add",
                        onPress: () => router.setParams({ view: "drafts", compose: "1" }),
                      }
                    : undefined
                }
              />
            ) : null}
          </Section>
        ) : null}
      </ScrollView>
      {canEdit && dismissed && scopeIsCurrent(dismissed.scope) ? (
        <View
          style={[
            styles.undoBar,
            {
              backgroundColor: colors.onSurface,
              borderRadius: shape.medium,
              bottom: spacing.large,
              start: spacing.extraLarge,
              paddingStart: spacing.large,
              end: spacing.extraLarge,
            },
          ]}
          accessibilityRole="alert"
        >
          <Text style={[typography.bodyMedium, { color: colors.background, flex: 1 }]}>
            Failed post dismissed
          </Text>
          <Button
            title="Undo"
            intent="ordinary"
            onPress={() =>
              restoreFailed.mutate({
                publicationId: dismissed.publication.id,
                scope: dismissed.scope,
              })
            }
            loading={restoreFailed.isPending}
            style={styles.undoButton}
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

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  const theme = useNativeTheme();
  const { colors, spacing, typography } = theme.manifest;
  return (
    <View style={{ gap: spacing.small }}>
      <Text
        accessibilityRole="header"
        style={[
          typography.titleMedium,
          {
            color: colors.onSurface,
            marginHorizontal: spacing.extraSmall,
          },
        ]}
      >
        {title}
        {count > 0 ? ` · ${count}` : ""}
      </Text>
      {children}
    </View>
  );
}

function QueueRow({ publication }: { publication: PublicationListItem }) {
  return (
    <PublicationRow
      publication={publication}
      showStatus
      detail={formatDateTime(publication.scheduled_at)}
      onPress={() =>
        router.push({
          pathname: "/publications/[id]",
          params: { id: publication.id },
        })
      }
    />
  );
}

function FailedCard({
  publication,
  onRetry,
  canEdit,
  dismissing,
  onDismiss,
  pending,
}: {
  publication: PublicationListItem;
  canEdit: boolean;
  dismissing: boolean;
  onRetry: () => void;
  onDismiss: () => void;
  pending: boolean;
}) {
  const theme = useNativeTheme();
  const { colors, spacing, typography } = theme.manifest;
  const { width, fontScale } = useWindowDimensions();
  const stack = width < 360 || fontScale >= 1.4;
  const errors = (publication.renditions ?? [])
    .filter((rendition) => rendition.status === "failed")
    .map((rendition) => ({
      platform: rendition.platform,
      message: rendition.error_message,
    }));
  return (
    <SwipeAction
      edge="start"
      tone="success"
      label="Dismiss"
      enabled={canEdit && !pending && !dismissing}
      onAction={onDismiss}
    >
      <ContentSection
        style={[!stack && styles.row, { gap: spacing.medium, paddingVertical: spacing.large }]}
      >
        <PressableSurface
          containerStyle={stack ? undefined : { flex: 1, minWidth: 0 }}
          onPress={() =>
            router.push({
              pathname: "/publications/[id]",
              params: { id: publication.id },
            })
          }
        >
          <View style={{ gap: spacing.small }}>
            <Text style={[typography.bodyLarge, { color: colors.onSurface }]} numberOfLines={2}>
              {titleFor(publication)}
            </Text>
            <StatusBadge status="failed" />
            {errors.slice(0, 2).map((error, index) => (
              <BodyText key={index} numberOfLines={2}>
                {error.platform ? `${platformLabel(error.platform)}: ` : ""}
                {error.message ?? "Post failed"}
              </BodyText>
            ))}
            <BodyText>{relativeTime(publication.updated_at)}</BodyText>
          </View>
        </PressableSurface>
        {canEdit ? (
          <View style={[stack && styles.inlineActions, { gap: spacing.extraSmall }]}>
            {canRetryFailed(publication) ? (
              <Button
                title="Retry"
                intent="ordinary"
                onPress={onRetry}
                disabled={pending || dismissing}
                loading={pending}
                style={styles.retryButton}
              />
            ) : null}
            <Button
              title="Dismiss"
              intent="quiet"
              onPress={onDismiss}
              disabled={pending}
              loading={dismissing}
            />
          </View>
        ) : null}
      </ContentSection>
    </SwipeAction>
  );
}

function titleFor(publication: PublicationListItem): string {
  if (publication.title) return publication.title;
  for (const rendition of publication.renditions ?? []) {
    if (rendition.body) return rendition.body.split("\n")[0];
  }
  return "Untitled";
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
  },
  retryButton: {
    paddingHorizontal: 12,
  },
  inlineActions: { flexDirection: "row", flexWrap: "wrap" },
  undoBar: {
    alignItems: "center",
    flexDirection: "row",
    position: "absolute",
  },
  undoButton: {
    minHeight: 48,
  },
});
