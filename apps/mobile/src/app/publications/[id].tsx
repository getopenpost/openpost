import { FormScrollView } from "@/components/form-scroll-view";
import { BottomDrawer } from "@/components/bottom-drawer";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { PublicationReviews } from "@/components/publication-reviews";
import { PostLinkClicks } from "@/components/link-report";
import { NativeText as Text } from "@/components/native-text";
import { Figure } from "@/components/figure";
import { DestinationRow } from "@/components/posts/destination-row";
import { PostStatus } from "@/components/posts/post-status";
import { MediaImage } from "@/components/media-image";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { BodyText, Button, IconButton, Screen } from "@/components/ui";
import { openAccountSettings } from "@/lib/account-settings";
import { api, errorMessage } from "@/lib/api/client";
import { isPast, nextHour, SchedulePicker } from "@/lib/composer/schedule-picker";
import { usePendingAction } from "@/lib/use-pending-action";
import { dayTitle, formatDateTime, formatTime } from "@/lib/format";
import { canRetryFailed } from "@/lib/failed-destinations";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { invalidatePublicationData } from "@/lib/query-cache";
import {
  currentWorkspaceId,
  prefetchPublicationEditor,
  useAccounts,
  usePublication,
  useWorkspaceCapabilities,
} from "@/lib/queries";
import type { PublicationActivity } from "@/lib/query-policy";
import { getWorkspaceId } from "@/lib/api/token-store";
import {
  captureWorkspaceQueryScope,
  queryActorScopeIsCurrent,
  requireCurrentQueryActor,
  requireCurrentQuerySession,
  workspaceQueryScopeIsCurrent,
  type WorkspaceQueryScope,
} from "@/lib/query-session";
import { cardPresentation, useNativeTheme } from "@/theme";

type PublicationMutationScope = WorkspaceQueryScope & {
  publicationId: string;
};

type RescheduleRequest = {
  scope: PublicationMutationScope;
  when: Date;
};

export default function PostScreen() {
  const theme = useNativeTheme();
  const { colors, spacing, typography } = theme.manifest;
  const queryClient = useQueryClient();
  const accounts = useAccounts();
  const canEdit = Boolean(useWorkspaceCapabilities()?.can_edit);
  const [expandedDestination, setExpandedDestination] = useState<string | null>(null);
  const { id } = useLocalSearchParams<{ id: string }>();
  const [newDate, setNewDate] = useState<Date | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const { pending: acting, run: runOnce } = usePendingAction();
  const [deleteRevision, setDeleteRevision] = useState<number | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const publication = usePublication(id, "live");

  function captureScope(): PublicationMutationScope {
    return {
      ...captureWorkspaceQueryScope(currentWorkspaceId()),
      publicationId: id,
    };
  }

  function scopeIsCurrent(scope: WorkspaceQueryScope): boolean {
    return workspaceQueryScopeIsCurrent(scope, getWorkspaceId());
  }

  function invalidate(
    scope: PublicationMutationScope,
    {
      activities,
      calendar = false,
    }: {
      activities: readonly PublicationActivity[];
      calendar?: boolean;
    },
  ) {
    if (!queryActorScopeIsCurrent(scope)) return;
    void invalidatePublicationData(queryClient, {
      workspaceId: scope.workspaceId,
      publicationId: scope.publicationId,
      activities,
      calendar,
    });
  }

  async function run(
    action: (scope: PublicationMutationScope) => Promise<unknown>,
    refresh: {
      activities: readonly PublicationActivity[];
      calendar?: boolean;
    },
  ): Promise<void> {
    const scope = captureScope();
    await runOnce(async () => {
      setActionError(null);
      try {
        await action(scope);
        if (scopeIsCurrent(scope)) void successHaptic();
      } catch (err) {
        if (scopeIsCurrent(scope)) {
          setActionError(err instanceof Error ? err.message : "Action failed");
          void errorHaptic();
        }
      } finally {
        invalidate(scope, refresh);
      }
    });
  }

  const pub = publication.data;

  async function reconnect(accountId: string) {
    setActionError(null);
    try {
      await openAccountSettings(accountId, pub?.workspace_id ?? currentWorkspaceId());
    } catch {
      setActionError("Could not open account settings. Try again.");
      return;
    }
    void accounts.refetch();
    void publication.refetch();
  }

  const reschedule = useMutation({
    mutationFn: async ({ scope, when }: RescheduleRequest) => {
      if (!pub) throw new Error("Not loaded");
      requireCurrentQuerySession(scope);
      const requestApi = api();
      const updated = await requestApi.PUT("/publications/{id}", {
        params: { path: { id: scope.publicationId } },
        body: {
          expected_revision: pub.revision ?? 0,
          scheduled_at: when.toISOString(),
        },
      });
      if (updated.error) {
        throw new Error(errorMessage(updated.response, "Could not reschedule", updated.error));
      }
      requireCurrentQueryActor(scope);
      const revision = updated.data?.revision ?? (pub.revision ?? 0) + 1;
      const { error, response } = await requestApi.POST("/publications/{id}/schedule", {
        params: { path: { id: scope.publicationId } },
        body: { expected_revision: revision },
      });
      if (error) throw new Error(errorMessage(response, "Could not schedule", error));
      requireCurrentQueryActor(scope);
    },
    onSuccess: (_, { scope }) => {
      if (scopeIsCurrent(scope)) {
        setNewDate(null);
        void successHaptic();
      }
      invalidate(scope, { activities: ["scheduled"], calendar: true });
    },
    onError: (err, { scope }) => {
      if (scopeIsCurrent(scope)) {
        setActionError(err.message);
        void errorHaptic();
      }
      invalidate(scope, { activities: ["scheduled"], calendar: true });
    },
  });

  if (publication.isPending && !pub) {
    return (
      <Screen safeTop={false} style={styles.coldState}>
        <DelayedQueryPlaceholder
          pending
          shape="detail"
          offline={publication.fetchStatus === "paused"}
        />
      </Screen>
    );
  }

  if (!pub) {
    return (
      <Screen safeTop={false} style={styles.coldState}>
        <InitialQueryError
          title="Could not load this post"
          message={
            publication.error instanceof Error ? publication.error.message : "Failed to load"
          }
          retry={() => void publication.refetch()}
          secondaryAction={{ label: "Go back", onPress: () => router.back() }}
        />
      </Screen>
    );
  }

  const status = pub.status;
  const canDelete =
    canEdit && (status === "failed" || status === "scheduled") && pub.revision !== undefined;
  const body = pub.source_text || pub.renditions?.find((rendition) => rendition.body)?.body || "";
  // Posts without their own title carry the opening of their text as one.
  const title = pub.title?.trim().replace(/(…|\.\.\.)$/, "") ?? "";
  const showTitle = Boolean(title) && !plainText(body).startsWith(plainText(title));

  const when = status === "published" ? pub.actual_run_at || pub.scheduled_at : pub.scheduled_at;
  const revision = pub.revision ?? 0;
  const dismissed = Boolean(pub.failure_dismissed_at);
  const editable = canEdit && (status === "draft" || status === "ready");
  const canReschedule = canEdit && status === "scheduled";
  const canRetry = canEdit && status === "failed" && canRetryFailed(pub);
  const canDismiss = canEdit && status === "failed";
  const shownError = newDate === null && deleteRevision === null ? actionError : null;
  const hasActions = editable || canReschedule || canRetry || Boolean(shownError);

  const schedule = () =>
    run(
      async (scope) => {
        const { error, response } = await api().POST("/publications/{id}/schedule", {
          params: { path: { id: scope.publicationId } },
          body: { expected_revision: revision },
        });
        if (error) throw new Error(errorMessage(response, "Could not schedule", error));
      },
      { activities: ["draft", "scheduled"], calendar: true },
    );

  const cancelSchedule = () =>
    run(
      async (scope) => {
        const { error, response } = await api().POST("/publications/{id}/cancel", {
          params: { path: { id: scope.publicationId } },
          body: { expected_revision: revision },
        });
        if (error) throw new Error(errorMessage(response, "Could not cancel", error));
      },
      { activities: ["draft", "scheduled"], calendar: true },
    );

  const retry = () =>
    run(
      async (scope) => {
        const { error, response } = await api().POST("/publications/{id}/retry-failed", {
          params: { path: { id: scope.publicationId } },
        });
        if (error) throw new Error(errorMessage(response, "Could not retry", error));
      },
      { activities: ["failed", "scheduled"], calendar: true },
    );

  const toggleDismissed = () =>
    run(
      async (scope) => {
        const params = { path: { id: scope.publicationId } };
        const result = dismissed
          ? await api().DELETE("/publications/{id}/failure-dismissal", { params })
          : await api().POST("/publications/{id}/failure-dismissal", { params });
        if (result.error)
          throw new Error(
            errorMessage(result.response, "Could not update failed post", result.error),
          );
      },
      { activities: ["failed"] },
    );

  return (
    <Screen safeTop={false}>
      <Stack.Screen
        options={{
          title: "",
          headerTintColor: colors.onSurface,
          headerRight:
            canDelete || canDismiss || canReschedule
              ? () => (
                  <IconButton label="More actions" role="more" onPress={() => setMenuOpen(true)} />
                )
              : undefined,
        }}
      />
      <FormScrollView
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.doubleExtraLarge + spacing.extraLarge,
        }}
      >
        {publication.isError ? (
          <QueryNotice
            message="Could not refresh this post. The current copy remains visible."
            retry={() => void publication.refetch()}
          />
        ) : null}
        {publication.fetchStatus === "paused" ? (
          <QueryNotice message="You are offline. The current post remains visible." offline />
        ) : null}

        <View style={{ gap: spacing.medium }}>
          <View style={styles.headerRow}>
            {when ? (
              <View style={{ flexShrink: 1 }}>
                <BodyText>{dayTitle(new Date(when))}</BodyText>
                <Figure size="medium" value={formatTime(when)} />
              </View>
            ) : null}
            <PostStatus status={status} />
          </View>
          {showTitle ? (
            <Text
              accessibilityRole="header"
              style={[typography.titleLarge, { color: colors.onSurface }]}
            >
              {pub.title}
            </Text>
          ) : null}
          {body ? (
            <Text selectable style={[typography.bodyLarge, { color: colors.onSurface }]}>
              {body}
            </Text>
          ) : null}
          {(pub.media ?? [])
            .filter((media) => media.mime_type?.startsWith("image/"))
            .map((media) => (
              <MediaImage
                key={media.id}
                uri={media.url}
                size="original"
                contentFit="cover"
                style={{
                  width: "100%",
                  aspectRatio: previewRatio(media.width, media.height),
                  borderRadius: cardPresentation(theme.manifest).borderRadius,
                }}
                accessibilityLabel={media.alt_text || media.original_filename || "Post image"}
              />
            ))}
        </View>

        {hasActions ? (
          <View style={{ gap: spacing.small }}>
            {shownError ? (
              <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
                {shownError}
              </BodyText>
            ) : null}
            {editable ? (
              <Button
                title="Edit"
                intent="focal"
                onPress={() => {
                  const scope = captureScope();
                  void prefetchPublicationEditor(
                    queryClient,
                    scope.workspaceId,
                    scope.publicationId,
                  );
                  router.push({
                    pathname: "/publications/[id]/edit",
                    params: { id: scope.publicationId },
                  });
                }}
              />
            ) : null}
            {editable && pub.scheduled_at ? (
              <Button
                title={`Schedule for ${formatDateTime(pub.scheduled_at)}`}
                intent="ordinary"
                loading={acting}
                onPress={() => void schedule()}
              />
            ) : null}
            {canReschedule ? (
              <Button
                title="Reschedule"
                icon="clock"
                disabled={acting}
                intent="ordinary"
                onPress={() => {
                  setActionError(null);
                  setNewDate(pub.scheduled_at ? new Date(pub.scheduled_at) : nextHour());
                }}
              />
            ) : null}
            {canRetry ? (
              <Button
                title="Retry failed networks"
                intent="focal"
                loading={acting}
                onPress={() => void retry()}
              />
            ) : null}
          </View>
        ) : null}

        {pub.renditions?.length ? (
          <RowGroup title="Where it goes">
            {pub.renditions.map((rendition) => (
              <DestinationRow
                key={rendition.id}
                account={accounts.data?.find(({ id }) => id === rendition.social_account_id)}
                canEdit={canEdit}
                expanded={expandedDestination === rendition.id}
                onReconnect={(accountId) => void reconnect(accountId)}
                onToggle={() =>
                  setExpandedDestination((current) =>
                    current === rendition.id ? null : rendition.id,
                  )
                }
                rendition={rendition}
              />
            ))}
          </RowGroup>
        ) : null}

        {status === "published" ||
        pub.renditions?.some((rendition) => rendition.status === "published") ? (
          <PostLinkClicks
            key={`${pub.workspace_id}:${pub.id}:clicks`}
            publicationId={pub.id}
            accounts={accounts.data ?? []}
          />
        ) : null}

        {pub.review_state ? (
          <PublicationReviews key={`${pub.workspace_id}:${pub.id}`} publication={pub} />
        ) : null}
      </FormScrollView>
      <BottomDrawer
        compact
        open={menuOpen}
        title="Post actions"
        onDismiss={() => setMenuOpen(false)}
      >
        <RowGroup>
          {canReschedule ? (
            <PressableRow
              icon="close"
              title="Cancel schedule"
              disabled={acting}
              onPress={() => {
                setMenuOpen(false);
                void cancelSchedule();
              }}
            />
          ) : null}
          {canDismiss ? (
            <PressableRow
              icon={dismissed ? "undo" : "check"}
              title={dismissed ? "Restore in failed posts" : "Dismiss from failed posts"}
              disabled={acting}
              onPress={() => {
                setMenuOpen(false);
                void toggleDismissed();
              }}
            />
          ) : null}
          {canDelete ? (
            <PressableRow
              icon="delete"
              tone="destructive"
              title="Delete post"
              onPress={() => {
                setMenuOpen(false);
                setDeleteRevision(pub.revision ?? null);
              }}
            />
          ) : null}
        </RowGroup>
      </BottomDrawer>
      {newDate && canEdit && status === "scheduled" ? (
        <BottomDrawer
          compact
          open
          title="Reschedule"
          dismissible={!reschedule.isPending}
          onDismiss={() => setNewDate(null)}
        >
          <SchedulePicker value={newDate} onChange={setNewDate} />
          {actionError ? <QueryNotice message={actionError} /> : null}
          <Button
            title={
              isPast(newDate)
                ? "Choose a later time"
                : `Move to ${formatDateTime(newDate.toISOString())}`
            }
            intent="focal"
            loading={reschedule.isPending}
            disabled={
              isPast(newDate) ||
              // The time can be saved even when queueing it failed, so leave a way to try again.
              (!actionError && newDate.getTime() === new Date(pub.scheduled_at ?? 0).getTime())
            }
            onPress={() => {
              setActionError(null);
              reschedule.mutate({ scope: captureScope(), when: newDate });
            }}
          />
        </BottomDrawer>
      ) : null}
      <ConfirmDrawer
        open={deleteRevision !== null}
        title="Delete post?"
        body="This removes it from the queue permanently."
        confirmLabel="Delete"
        errorMessage={actionError ?? "Could not delete the post. Try again."}
        onDismiss={() => setDeleteRevision(null)}
        onConfirm={async () => {
          const scope = captureScope();
          if (!canEdit || deleteRevision === null) throw new Error("Cannot delete this post.");
          requireCurrentQuerySession(scope);
          setActionError(null);
          try {
            const { error, response } = await api().DELETE("/publications/{id}", {
              params: {
                path: { id: scope.publicationId },
                query: { confirm: true, expected_revision: deleteRevision },
              },
            });
            if (error) throw new Error(errorMessage(response, "Could not delete", error));
          } catch (cause) {
            if (scopeIsCurrent(scope)) {
              setActionError(cause instanceof Error ? cause.message : "Could not delete the post.");
            }
            throw cause;
          } finally {
            invalidate(scope, {
              activities: ["scheduled", "failed"],
              calendar: true,
            });
          }
          if (scopeIsCurrent(scope)) router.back();
        }}
      />
    </Screen>
  );
}

function plainText(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

/** A tall image is cropped here; its destination shows all of it. */
function previewRatio(width?: number | null, height?: number | null): number {
  return width && height ? Math.max(width / height, 0.8) : 1.5;
}

const styles = StyleSheet.create({
  coldState: {
    paddingHorizontal: 20,
    paddingTop: 72,
  },
  headerRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
    justifyContent: "space-between",
  },
});
