import {
  mediaQueryKeys,
  reconcileMediaListItemMutation,
  type MediaListItem,
} from "@openpost/query-catalog";
import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { BottomDrawer, useDrawerInputSpace } from "@/components/bottom-drawer";
import { describeMedia, trashMedia } from "@/components/media/media-changes";
import { mediaDetail, mediaKind } from "@/components/media/media-words";
import { MediaPlayer } from "@/components/media/media-player";
import { MediaImage } from "@/components/media-image";
import { NativeText } from "@/components/native-text";
import { BodyText, Button, TextField } from "@/components/ui";
import { getWorkspaceId } from "@/lib/api/token-store";
import { useCreateDraft } from "@/lib/create-draft";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { useWorkspaceCapabilities } from "@/lib/queries";
import { captureWorkspaceQueryScope, workspaceQueryScopeIsCurrent } from "@/lib/query-session";
import { usePendingAction } from "@/lib/use-pending-action";
import { useNativeTheme } from "@/theme";

/** The Save row under the description, clear of the keyboard's word suggestions. */
const SAVE_ROOM = 108;

/** One file, large, with its description and what can be done with it. */
export function MediaView({
  item,
  onClose,
  workspaceId,
}: {
  item: MediaListItem;
  onClose: () => void;
  workspaceId: string;
}) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const canEdit = Boolean(useWorkspaceCapabilities()?.can_edit);
  const queryClient = useQueryClient();
  const createDraft = useCreateDraft();
  const { pending, run } = usePendingAction();
  const [acting, setActing] = useState<"describe" | "post" | "delete" | null>(null);
  const [saved, setSaved] = useState(item.alt_text);
  const [words, setWords] = useState(item.alt_text);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const kind = mediaKind(item.mime_type);
  const changed = words.trim() !== saved.trim();

  function act(
    action: NonNullable<typeof acting>,
    work: (current: () => boolean) => Promise<void>,
  ) {
    const scope = captureWorkspaceQueryScope(workspaceId);
    const current = () => workspaceQueryScopeIsCurrent(scope, getWorkspaceId());
    void run(async () => {
      setActing(action);
      setError("");
      try {
        await work(current);
      } catch (cause) {
        if (!current()) return;
        setError(cause instanceof Error ? cause.message : "That did not work. Try again.");
        void errorHaptic();
      } finally {
        setActing(null);
      }
    });
  }
  const describe = () =>
    act("describe", async (current) => {
      const alt_text = words.trim();
      await describeMedia(item.id, alt_text);
      if (!current()) return;
      setSaved(alt_text);
      void successHaptic();
      await reconcileMediaListItemMutation(queryClient, {
        workspaceId,
        mediaId: item.id,
        update: (media) => ({ ...media, alt_text }),
        canReconcile: current,
      });
    });
  const startPost = () =>
    act("post", async (current) => {
      const { publication } = await createDraft.mutateAsync({
        scope: captureWorkspaceQueryScope(workspaceId),
        text: "",
        mediaId: item.id,
      });
      if (!current()) return;
      onClose();
      router.push({ pathname: "/publications/[id]/edit", params: { id: publication.id } });
    });
  const remove = () =>
    act("delete", async (current) => {
      await trashMedia(item.id);
      if (!current()) return;
      void queryClient.invalidateQueries({ queryKey: mediaQueryKeys.lists(workspaceId) });
      onClose();
    });

  return (
    <BottomDrawer
      open
      title={kind === "image" ? "Image" : kind === "video" ? "Video" : kind ? "Audio" : "File"}
      // A drag must not throw away words that are not saved yet.
      dismissible={!pending && !changed}
      onDismiss={onClose}
    >
      {kind === "image" ? (
        <MediaImage
          uri={item.url}
          contentFit="contain"
          accessibilityLabel={saved || item.original_filename || "Preview"}
          style={{
            alignSelf: "center",
            aspectRatio: item.width && item.height ? item.width / item.height : 1,
            borderRadius: shape.large,
            maxHeight: 380,
            maxWidth: "100%",
            width: "100%",
          }}
        />
      ) : kind ? (
        <MediaPlayer item={item} />
      ) : null}
      {canEdit && kind !== "audio" && kind ? (
        <Description
          changed={changed}
          disabled={pending}
          noun={kind}
          onCancel={() => setWords(saved)}
          onChangeText={setWords}
          onSave={describe}
          saving={acting === "describe"}
          words={words}
        />
      ) : saved ? (
        <BodyText selectable style={{ color: colors.onSurface }}>
          {saved}
        </BodyText>
      ) : null}
      <View style={{ gap: 2 }}>
        <NativeText
          selectable
          ellipsizeMode="middle"
          numberOfLines={2}
          style={[typography.bodyLarge, { color: colors.onSurface, fontSize: 15 }]}
        >
          {item.original_filename || "Untitled"}
        </NativeText>
        <BodyText>{mediaDetail(item)}</BodyText>
      </View>
      {error ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
          {error}
        </BodyText>
      ) : null}
      {!canEdit || changed ? null : confirming ? (
        <View style={{ gap: spacing.small }}>
          <Button
            title="Move to Trash"
            intent="destructive"
            loading={acting === "delete"}
            disabled={pending}
            onPress={remove}
          />
          <Button
            title="Keep it"
            intent="quiet"
            disabled={pending}
            onPress={() => setConfirming(false)}
          />
        </View>
      ) : (
        <View style={{ gap: spacing.small }}>
          <Button
            title="Use in a post"
            intent="focal"
            loading={acting === "post"}
            disabled={pending}
            onPress={startPost}
          />
          {item.can_delete ? (
            <Button
              title="Delete"
              intent="quiet"
              disabled={pending}
              onPress={() => setConfirming(true)}
            />
          ) : null}
        </View>
      )}
    </BottomDrawer>
  );
}

function Description({
  changed,
  disabled,
  noun,
  onCancel,
  onChangeText,
  onSave,
  saving,
  words,
}: {
  changed: boolean;
  disabled: boolean;
  noun: string;
  onCancel: () => void;
  onChangeText: (words: string) => void;
  onSave: () => void;
  saving: boolean;
  words: string;
}) {
  const { spacing } = useNativeTheme().manifest;
  const reserve = useDrawerInputSpace();
  // Keeps Save above the keyboard with the field it belongs to.
  useEffect(() => {
    reserve(changed ? SAVE_ROOM : 0);
    return () => reserve(0);
  }, [changed, reserve]);
  return (
    <View style={{ gap: spacing.small }}>
      <TextField
        accessibilityLabel="Description"
        editable={!disabled}
        multiline
        onChangeText={onChangeText}
        placeholder={`Describe this ${noun}`}
        style={{ minHeight: 84, paddingVertical: spacing.medium }}
        textAlignVertical="top"
        value={words}
      />
      {changed ? (
        <View style={{ flexDirection: "row", gap: spacing.small, justifyContent: "flex-end" }}>
          <Button title="Cancel" intent="quiet" disabled={disabled} onPress={onCancel} />
          <Button
            title="Save"
            accessibilityLabel="Save description"
            intent="focal"
            loading={saving}
            disabled={disabled}
            onPress={onSave}
            style={{ minWidth: 104 }}
          />
        </View>
      ) : null}
    </View>
  );
}
