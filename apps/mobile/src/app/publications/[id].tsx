import { FormScrollView } from "@/components/form-scroll-view";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { PressableSurface } from "@/components/pressable-row";
import { PublicationReviews } from "@/components/publication-reviews";
import { PostLinkClicks } from "@/components/link-report";
import { NativeText as Text } from "@/components/native-text";
import { AccountAvatar } from "@/components/account-avatar";
import { MediaImage } from "@/components/media-image";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import DateTimePicker from "@react-native-community/datetimepicker";
import { useState } from "react";
import { ActivityIndicator, Linking, Platform, StyleSheet, View } from "react-native";

import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import {
  BodyText,
  Button,
  ContentSection,
  Screen,
  StatusBadge,
  SectionHeader,
} from "@/components/ui";
import { api, errorMessage } from "@/lib/api/client";
import { applyPickerValue, firstPickerStep, type PickerStep } from "@/lib/date-time-picker";
import { canRetryFailed, networkUrl, opensNetwork } from "@/lib/failed-destinations";
import { refusedPartMessages } from "@/lib/refused-parts";
import { accountHandle, formatDateTime, platformLabel } from "@/lib/format";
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
import { useNativeTheme } from "@/theme";
import { textCardImages } from "@/lib/delivery-media";
import { attachmentRequirement, renditionImages } from "@/lib/publication-renditions";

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
  const [pickerStep, setPickerStep] = useState<PickerStep | null>(null);
  const [newDate, setNewDate] = useState<Date | null>(null);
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
  }

  const pub = publication.data;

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
        throw new Error(await errorMessage(updated.response, "Could not reschedule"));
      }
      requireCurrentQueryActor(scope);
      const revision = updated.data?.revision ?? (pub.revision ?? 0) + 1;
      const { error, response } = await requestApi.POST("/publications/{id}/schedule", {
        params: { path: { id: scope.publicationId } },
        body: { expected_revision: revision },
      });
      if (error) throw new Error(await errorMessage(response, "Could not schedule"));
      requireCurrentQueryActor(scope);
    },
    onSuccess: (_, { scope }) => {
      if (scopeIsCurrent(scope)) {
        setPickerStep(null);
        setNewDate(null);
        void successHaptic();
      }
      invalidate(scope, { activities: ["scheduled"], calendar: true });
    },
    onError: (err, { scope }) => {
      if (scopeIsCurrent(scope)) {
        setNewDate(null);
        setActionError(err.message);
        void errorHaptic();
      }
      invalidate(scope, { activities: ["scheduled"], calendar: true });
    },
  });

  if (publication.isPending && !pub) {
    return (
      <Screen style={styles.coldState}>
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
      <Screen style={styles.coldState}>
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
  const body = pub.source_text || pub.renditions?.find((rendition) => rendition.body)?.body || "";

  return (
    <Screen safeTop={false}>
      <Stack.Screen
        options={{
          title: "",
          headerTintColor: colors.onSurface,
          headerBackTitle: "Back",
        }}
      />
      <FormScrollView
        contentContainerStyle={{
          gap: spacing.large,
          padding: spacing.large,
          paddingBottom: spacing.doubleExtraLarge + spacing.extraLarge,
        }}
      >
        {actionError ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {actionError}
          </BodyText>
        ) : null}
        {publication.isError ? (
          <QueryNotice
            message="Could not refresh this post. The current copy remains visible."
            retry={() => void publication.refetch()}
          />
        ) : null}
        {publication.fetchStatus === "paused" ? (
          <QueryNotice message="You are offline. The current post remains visible." offline />
        ) : null}

        <ContentSection style={{ gap: spacing.small }}>
          <View style={[styles.headerRow, { gap: spacing.small }]}>
            <StatusBadge status={status} />
            {pub.scheduled_at ? <BodyText>{formatDateTime(pub.scheduled_at)}</BodyText> : null}
          </View>
          {pub.title ? (
            <Text
              accessibilityRole="header"
              style={[typography.titleLarge, { color: colors.onSurface }]}
            >
              {pub.title}
            </Text>
          ) : null}
          {body ? (
            <BodyText selectable style={{ color: colors.onSurface }}>
              {body}
            </BodyText>
          ) : null}
        </ContentSection>

        {(pub.media ?? [])
          .filter((media) => media.mime_type?.startsWith("image/"))
          .map((media) => (
            <MediaImage
              key={media.id}
              uri={media.url}
              size="original"
              contentFit="contain"
              style={{ width: "100%", height: 200 }}
              accessibilityLabel={media.original_filename || "Post image"}
            />
          ))}
        <View style={{ gap: spacing.small }}>
          <SectionHeader label={`Destinations · ${pub.renditions?.length ?? 0}`} />
          {(pub.renditions ?? []).map((rendition) => {
            const account = accounts.data?.find(
              (account) => account.id === rendition.social_account_id,
            );
            const platform = platformLabel(rendition.platform);
            const label = accountHandle(
              account?.account_username,
              platform,
              rendition.platform,
              account?.alias,
            );
            const expanded = expandedDestination === rendition.id;
            return (
              <View
                key={rendition.id}
                style={{
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderBottomColor: colors.outlineVariant,
                }}
              >
                <PressableSurface
                  accessibilityRole="button"
                  accessibilityLabel={`${platform}, ${label}, ${rendition.status}`}
                  accessibilityState={{ expanded }}
                  onPress={() => setExpandedDestination(expanded ? null : rendition.id)}
                  style={[styles.renditionRow, { minHeight: 52 }]}
                >
                  <AccountAvatar
                    name={label}
                    platform={rendition.platform}
                    avatarUrl={account?.account_avatar_url}
                  />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text
                      numberOfLines={2}
                      style={[typography.labelLarge, { color: colors.onSurface }]}
                    >
                      {label}
                    </Text>
                    {label !== platform ? <BodyText>{platform}</BodyText> : null}
                  </View>
                  <StatusBadge status={rendition.status} />
                </PressableSurface>
                {rendition.error_message ? (
                  <BodyText
                    selectable
                    style={{
                      color:
                        rendition.status === "publishing" ? colors.onSurfaceVariant : colors.error,
                      paddingBottom: spacing.small,
                    }}
                  >
                    {rendition.error_message}
                    {rendition.error_retry_at
                      ? `\n${rendition.status === "publishing" ? "Next check" : "Retrying"} ${formatDateTime(rendition.error_retry_at)}`
                      : ""}
                  </BodyText>
                ) : null}
                {refusedPartMessages(rendition).map((message) => (
                  <BodyText key={message} selectable style={{ paddingBottom: spacing.small }}>
                    {message}
                  </BodyText>
                ))}
                {opensNetwork(rendition) && networkUrl(rendition) ? (
                  <Button
                    title={`Open ${platform}`}
                    intent="ordinary"
                    accessibilityLabel={`Open ${platform}: ${label}`}
                    onPress={() => void Linking.openURL(networkUrl(rendition))}
                  />
                ) : null}
                {expanded ? (
                  <View style={{ gap: spacing.small, paddingBottom: spacing.small }}>
                    <BodyText selectable>{rendition.body || "No text"}</BodyText>
                    {textCardImages(rendition).map((media) => (
                      <MediaImage
                        key={media.id}
                        uri={media.url}
                        size="original"
                        accessibilityLabel={media.alt_text || "Post image"}
                        contentFit="contain"
                        style={{
                          width: "100%",
                          aspectRatio: media.width && media.height ? media.width / media.height : 1,
                        }}
                      />
                    ))}
                    {renditionImages(rendition).map((media) => (
                      <MediaImage
                        key={media.id}
                        uri={media.url}
                        size="original"
                        accessibilityLabel={media.alt_text || "Post image"}
                        contentFit="contain"
                        style={{
                          width: "100%",
                          aspectRatio: media.width && media.height ? media.width / media.height : 1,
                        }}
                      />
                    ))}
                    {(rendition.segments ?? []).flatMap((segment) => {
                      const requirement = attachmentRequirement(segment.settings);
                      return requirement &&
                        !segment.media?.some((item) =>
                          item.mime_type.startsWith(`${requirement.kind}/`),
                        )
                        ? [
                            <BodyText key={segment.id}>
                              {requirement.kind === "video" ? "Demo video needed" : "Image needed"}
                              {"\n"}
                              {requirement.brief}
                            </BodyText>,
                          ]
                        : [];
                    })}
                    {rendition.target_key && rendition.target_key !== rendition.platform ? (
                      <BodyText>{rendition.target_key}</BodyText>
                    ) : null}
                    {rendition.schedule_override ? (
                      <BodyText>{formatDateTime(rendition.schedule_override)}</BodyText>
                    ) : null}
                    {rendition.external_url ? (
                      <Button
                        title="View published post"
                        intent="quiet"
                        onPress={() => void Linking.openURL(rendition.external_url!)}
                      />
                    ) : null}
                  </View>
                ) : null}
              </View>
            );
          })}
        </View>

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

        {canEdit ? (
          <>
            <SectionHeader label="Actions" />
            <View style={{ gap: spacing.small }}>
              {status === "draft" || status === "ready" ? (
                <>
                  <Button
                    title="Edit"
                    intent="primary"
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
                  {pub.scheduled_at ? (
                    <Button
                      title="Schedule & queue"
                      intent="ordinary"
                      onPress={() =>
                        run(
                          async (scope) => {
                            const { error, response } = await api().POST(
                              "/publications/{id}/schedule",
                              {
                                params: { path: { id: scope.publicationId } },
                                body: { expected_revision: pub.revision ?? 0 },
                              },
                            );
                            if (error)
                              throw new Error(await errorMessage(response, "Could not schedule"));
                          },
                          {
                            activities: ["draft", "scheduled"],
                            calendar: true,
                          },
                        )
                      }
                    />
                  ) : null}
                </>
              ) : null}

              {status === "scheduled" ? (
                <>
                  <Button
                    title="Reschedule"
                    intent="ordinary"
                    onPress={() =>
                      setPickerStep((current) =>
                        current
                          ? null
                          : firstPickerStep(Platform.OS === "android" ? "android" : "ios"),
                      )
                    }
                  />
                  <Button
                    title="Cancel schedule"
                    intent="destructive"
                    onPress={() =>
                      run(
                        async (scope) => {
                          const { error, response } = await api().POST(
                            "/publications/{id}/cancel",
                            {
                              params: { path: { id: scope.publicationId } },
                              body: { expected_revision: pub.revision ?? 0 },
                            },
                          );
                          if (error)
                            throw new Error(await errorMessage(response, "Could not cancel"));
                        },
                        { activities: ["draft", "scheduled"], calendar: true },
                      )
                    }
                  />
                </>
              ) : null}

              {status === "failed" ? (
                <>
                  {canRetryFailed(pub) ? (
                    <Button
                      title="Retry failed destinations"
                      intent="primary"
                      onPress={() =>
                        run(
                          async (scope) => {
                            const { error, response } = await api().POST(
                              "/publications/{id}/retry-failed",
                              {
                                params: { path: { id: scope.publicationId } },
                              },
                            );
                            if (error)
                              throw new Error(await errorMessage(response, "Could not retry"));
                          },
                          { activities: ["failed", "scheduled"], calendar: true },
                        )
                      }
                    />
                  ) : null}
                  <Button
                    title={
                      pub.failure_dismissed_at
                        ? "Restore in failed posts"
                        : "Dismiss from failed posts"
                    }
                    intent="quiet"
                    onPress={() =>
                      run(
                        async (scope) => {
                          const result = pub.failure_dismissed_at
                            ? await api().DELETE("/publications/{id}/failure-dismissal", {
                                params: { path: { id: scope.publicationId } },
                              })
                            : await api().POST("/publications/{id}/failure-dismissal", {
                                params: { path: { id: scope.publicationId } },
                              });
                          if (result.error)
                            throw new Error(
                              await errorMessage(result.response, "Could not update failed post"),
                            );
                        },
                        { activities: ["failed"] },
                      )
                    }
                  />
                </>
              ) : null}

              {(status === "failed" || status === "scheduled") && pub.revision !== undefined ? (
                <Button
                  title="Delete post"
                  intent="destructive"
                  onPress={() => setDeleteRevision(pub.revision ?? null)}
                />
              ) : null}

              {status === "published" ? (
                <BodyText style={{ textAlign: "center" }}>
                  Published. Open a destination above to see the live post.
                </BodyText>
              ) : null}
            </View>
          </>
        ) : null}
        {canEdit && pickerStep && status === "scheduled" ? (
          <ContentSection style={{ marginTop: spacing.medium, gap: spacing.small }}>
            <DateTimePicker
              value={newDate ?? (pub.scheduled_at ? new Date(pub.scheduled_at) : nextHour())}
              mode={pickerStep}
              onChange={(event, date) => {
                if (event.type !== "set" || !date) {
                  setPickerStep(null);
                  return;
                }
                const result = applyPickerValue(
                  newDate ?? (pub.scheduled_at ? new Date(pub.scheduled_at) : nextHour()),
                  date,
                  pickerStep,
                );
                setNewDate(result.value);
                setPickerStep(result.nextStep);
                if (!result.nextStep) {
                  reschedule.mutate({ scope: captureScope(), when: result.value });
                }
              }}
            />
            {reschedule.isPending ? <ActivityIndicator color={colors.primary} /> : null}
            {newDate && reschedule.isPending ? (
              <BodyText>Moving to {formatDateTime(newDate.toISOString())}...</BodyText>
            ) : null}
          </ContentSection>
        ) : null}
      </FormScrollView>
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
            if (error) throw new Error(await errorMessage(response, "Could not delete"));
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

function nextHour(): Date {
  const date = new Date();
  date.setHours(date.getHours() + 1, 0, 0, 0);
  return date;
}

const styles = StyleSheet.create({
  coldState: {
    paddingHorizontal: 20,
    paddingTop: 72,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
  },
  renditionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
});
