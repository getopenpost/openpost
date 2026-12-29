import { FormScrollView } from "@/components/form-scroll-view";
import { Image } from "expo-image";
import { router, useFocusEffect } from "expo-router";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { RefreshControl, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { useShareIntentContext } from "expo-share-intent";

import { usePendingAction } from "@/lib/use-pending-action";
import { BottomDrawer } from "@/components/bottom-drawer";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { DitherPanel } from "@/components/dither-panel";
import { PublicationRow } from "@/components/publication-row";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { BodyText, Button, ContentTitle, EmptyState, IconButton, TextField } from "@/components/ui";
import { api, errorMessage } from "@/lib/api/client";
import { relativeTime } from "@/lib/format";
import { errorHaptic, selectionHaptic, successHaptic } from "@/lib/haptics";
import { attachmentSizeError, type PendingAttachment } from "@/lib/media";
import { CAMERA_PERMISSION_MESSAGE, pickMedia } from "@/lib/media-picker";
import { sendScratchpadEntry, sharedSource } from "@/lib/scratchpad";
import { stashPendingAttachments, stashSharedFiles } from "@/lib/share";
import { cacheCreatedPublication, invalidatePublicationData } from "@/lib/query-cache";
import { queryKeys } from "@/lib/query-policy";
import {
  currentWorkspaceId,
  prefetchPublicationEditor,
  usePublications,
  useWorkspaces,
} from "@/lib/queries";
import { getWorkspaceId } from "@/lib/api/token-store";
import {
  captureWorkspaceQueryScope,
  queryActorScopeIsCurrent,
  requireCurrentQuerySession,
  workspaceQueryScopeIsCurrent,
  type WorkspaceQueryScope,
} from "@/lib/query-session";
import { useNativeTheme } from "@/theme";

type CreateDraftRequest = {
  scope: WorkspaceQueryScope;
  text: string;
};

export default function DraftsScreen({ canEdit, compose }: { canEdit: boolean; compose: boolean }) {
  const { fontScale } = useWindowDimensions();
  const theme = useNativeTheme();
  const { colors, shape, spacing, typography } = theme.manifest;
  const captureButton = {
    flexBasis: 120 * Math.max(fontScale, 1),
    flexGrow: 1,
    flexShrink: 1,
    paddingHorizontal: spacing.small,
  };
  const queryClient = useQueryClient();
  const [idea, setIdea] = useState("");
  const [image, setImage] = useState<PendingAttachment | null>(null);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const ideaInputRef = useRef<TextInput | null>(null);
  const drafts = usePublications("draft");
  const workspaces = useWorkspaces();
  const [replacement, setReplacement] = useState<{
    image: PendingAttachment;
    focus?: () => void;
  } | null>(null);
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

  useFocusEffect(
    useCallback(() => {
      if (!compose || !canEdit || hasShareIntent) return;
      const frame = requestAnimationFrame(() => {
        ideaInputRef.current?.focus();
        router.setParams({ compose: undefined });
      });
      return () => cancelAnimationFrame(frame);
    }, [compose, canEdit, hasShareIntent]),
  );

  const createDraft = useMutation({
    onMutate: ({ scope }: CreateDraftRequest) =>
      queryClient.cancelQueries({
        queryKey: queryKeys.publicationActivity(scope.workspaceId, "draft"),
        exact: true,
      }),
    mutationFn: async ({ scope, text }: CreateDraftRequest) => {
      requireCurrentQuerySession(scope);
      const { data, error, response } = await api().POST("/publications", {
        body: {
          workspace_id: scope.workspaceId,
          creation_preset: "post",
          content_profile: "short_text",
          title: "",
          source_text: text,
        },
      });
      if (error || !data) throw new Error(await errorMessage(response, "Could not save draft"));
      return { publication: data, scope };
    },
    onSuccess: async ({ publication, scope }) => {
      if (!queryActorScopeIsCurrent(scope)) return;
      await queryClient.cancelQueries({
        queryKey: queryKeys.publicationActivity(scope.workspaceId, "draft"),
        exact: true,
      });
      if (!queryActorScopeIsCurrent(scope)) return;
      cacheCreatedPublication(queryClient, scope.workspaceId, publication);
      void invalidatePublicationData(queryClient, {
        workspaceId: scope.workspaceId,
        activities: ["draft"],
      });
    },
    onError: (_, { scope }) => {
      if (!queryActorScopeIsCurrent(scope)) return;
      void invalidatePublicationData(queryClient, {
        workspaceId: scope.workspaceId,
        activities: ["draft"],
      });
    },
  });

  async function quickCapture(buildWithAI = false) {
    const text = idea.trim();
    if (buildWithAI) {
      stashPendingAttachments(image ? [image] : []);
      router.push({
        pathname: "/ideate",
        params: {
          scratchpad: sendScratchpadEntry(currentWorkspaceId(), { idea: text }),
          attachments: image ? "1" : undefined,
        },
      });
      return;
    }
    if (!text && !image) return;
    const scope = captureWorkspaceQueryScope(currentWorkspaceId());
    setCaptureError(null);
    try {
      const { publication: draft } = await createDraft.mutateAsync({
        scope,
        text,
      });
      if (!workspaceQueryScopeIsCurrent(scope, getWorkspaceId())) return;
      stashPendingAttachments(image ? [image] : []);
      setIdea("");
      setImage(null);
      void successHaptic();
      void prefetchPublicationEditor(queryClient, scope.workspaceId, draft.id);
      router.push({
        pathname: "/publications/[id]/edit",
        params: {
          id: draft.id,
          celebrate: "1",
        },
      });
    } catch (err) {
      if (!workspaceQueryScopeIsCurrent(scope, getWorkspaceId())) return;
      setCaptureError(err instanceof Error ? err.message : "Could not save draft");
      void errorHaptic();
    }
  }

  async function pickImage(source: "library" | "camera" = "library") {
    try {
      const result = await pickMedia({ source, mediaTypes: ["images"] });
      const asset = result.canceled ? null : result.assets[0];
      if (!asset) return;
      const capturedAt = Date.now();
      applyImage(
        {
          localId: `local-${capturedAt}`,
          uri: asset.uri,
          mimeType: asset.mimeType ?? "image/jpeg",
          filename: asset.fileName ?? `photo-${capturedAt}.jpg`,
          size: asset.fileSize ?? null,
        },
        () => ideaInputRef.current?.focus(),
      );
    } catch (err) {
      setCaptureError(
        err instanceof Error && err.message === CAMERA_PERMISSION_MESSAGE
          ? err.message
          : source === "camera"
            ? "Could not open the camera. Try again."
            : "Could not open your photo library. Try again.",
      );
      void errorHaptic();
    }
  }

  function applyImage(nextImage: PendingAttachment, focus?: () => void) {
    const sizeError = attachmentSizeError(nextImage);
    if (sizeError) {
      setCaptureError(sizeError);
      void errorHaptic();
      focus?.();
      return;
    }

    if (image) {
      setReplacement({ image: nextImage, focus });
      return;
    }
    setImage(nextImage);
    setCaptureError(null);
    void selectionHaptic();
    focus?.();
  }

  async function makeSharedDraft() {
    const scope = captureWorkspaceQueryScope(currentWorkspaceId());
    resetShareIntent();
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
      setCaptureError("Could not create a draft from the shared content");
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

  const list = drafts.data ?? [];
  const hasDraftData = drafts.data !== undefined;

  return (
    <>
      <FormScrollView
        contentContainerStyle={{
          gap: spacing.large,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.large,
        }}
        refreshControl={
          <RefreshControl
            refreshing={drafts.isRefetching}
            onRefresh={() => void drafts.refetch()}
            tintColor={colors.onSurfaceVariant}
          />
        }
      >
        {canEdit ? (
          <DitherPanel>
            <TextField
              ref={ideaInputRef}
              value={idea}
              editable={!busy}
              onChangeText={setIdea}
              accessibilityLabel="Draft idea"
              placeholder="What are you building?"
              multiline
              textAlignVertical="top"
              imageKeyboard={{
                onImageReceived: (attachment, context) => applyImage(attachment, context.focus),
                onError: (message, context) => {
                  setCaptureError(message);
                  void errorHaptic();
                  context.focus();
                },
              }}
              style={[
                styles.ideaField,
                typography.bodyLarge,
                { backgroundColor: "transparent", borderColor: "transparent" },
              ]}
            />
            {image ? (
              <View
                style={[
                  styles.attachmentRow,
                  {
                    backgroundColor: colors.surface,
                    borderColor: colors.outlineVariant,
                    borderRadius: shape.medium,
                    gap: spacing.medium,
                    padding: spacing.small,
                  },
                ]}
              >
                <Image
                  source={{ uri: image.uri }}
                  style={[styles.attachmentThumb, { borderRadius: shape.small }]}
                  contentFit="cover"
                />
                <BodyText numberOfLines={1} style={{ color: colors.onSurface, flex: 1 }}>
                  {image.filename}
                </BodyText>
                <IconButton
                  label={`Remove ${image.filename}`}
                  role="delete"
                  color={colors.error}
                  disabled={busy}
                  onPress={() => setImage(null)}
                />
              </View>
            ) : null}
            <View style={[styles.captureActions, { gap: spacing.small }]}>
              <Button
                icon="gallery"
                title={image ? "Replace image" : "Add image"}
                intent="ordinary"
                disabled={busy}
                onPress={() => void run(() => pickImage())}
                style={captureButton}
              />
              <Button
                title="Camera"
                icon="camera"
                intent="ordinary"
                disabled={busy}
                onPress={() => void run(() => pickImage("camera"))}
                style={captureButton}
              />
            </View>
            {captureError ? (
              <BodyText accessibilityRole="alert" style={{ color: colors.error, marginTop: 6 }}>
                {captureError}
              </BodyText>
            ) : null}
            <View style={[styles.captureActions, { gap: spacing.small }]}>
              <Button
                title="Write with AI"
                icon="sparkles"
                intent="focal"
                onPress={() => void run(() => quickCapture(true))}
                disabled={busy}
                style={captureButton}
              />
              <Button
                title="Write post"
                intent="ordinary"
                style={captureButton}
                onPress={() => void run(() => quickCapture(false))}
                loading={createDraft.isPending}
                disabled={busy || (idea.trim().length === 0 && !image)}
              />
            </View>
          </DitherPanel>
        ) : null}

        <ContentTitle>Recent drafts</ContentTitle>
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
        {list.length === 0 && hasDraftData ? (
          <EmptyState
            title="No drafts yet"
            action={
              canEdit
                ? {
                    label: "New post",
                    icon: "add",
                    onPress: () => ideaInputRef.current?.focus(),
                  }
                : undefined
            }
          />
        ) : null}
        <View>
          {list.map((draft) => (
            <PublicationRow
              key={draft.id}
              publication={draft}
              detail={`Edited ${relativeTime(draft.updated_at)}`}
              onPress={() => {
                const workspaceId = currentWorkspaceId();
                void prefetchPublicationEditor(queryClient, workspaceId, draft.id);
                router.push({
                  pathname: canEdit ? "/publications/[id]/edit" : "/publications/[id]",
                  params: { id: draft.id },
                });
              }}
            />
          ))}
        </View>
      </FormScrollView>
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
      <ConfirmDrawer
        open={replacement !== null}
        title="Replace image?"
        body="Your current image will be removed."
        confirmLabel="Replace"
        onConfirm={() => {
          if (replacement) setImage(replacement.image);
          setCaptureError(null);
        }}
        onDismiss={() => {
          setReplacement(null);
          replacement?.focus?.();
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  ideaField: {
    minHeight: 80,
    paddingHorizontal: 0,
    paddingTop: 10,
  },
  attachmentRow: {
    alignItems: "center",
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    minHeight: 80,
  },
  attachmentThumb: {
    height: 64,
    width: 64,
  },
  captureActions: {
    alignItems: "stretch",
    flexDirection: "row",
    flexWrap: "wrap",
  },
});
