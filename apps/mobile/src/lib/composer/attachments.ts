import type { Dispatch, SetStateAction } from "react";
import type { Api } from "@/lib/api/client";
import { errorHaptic, selectionHaptic } from "@/lib/haptics";
import { MAX_MOBILE_ATTACHMENT_COUNT, attachmentSizeError, uploadAttachment } from "@/lib/media";
import { normalizePickedAttachments, pickMedia } from "@/lib/media-picker";
import { requireCurrentQueryActor, type WorkspaceQueryScope } from "@/lib/query-session";
import { recordNativeFirstComposition } from "@/lib/telemetry/composition";
import { workspaceScopeIsCurrent } from "./scope";

export type Attachment = {
  localId: string;
  uri?: string;
  mediaId?: string;
  mimeType: string;
  filename: string;
  size: number | null;
  status: "local" | "uploading" | "ready" | "error";
  altText: string;
};

type LocalAttachmentInput = Pick<Attachment, "mimeType" | "filename" | "size"> & {
  uri: string;
  localId?: string;
};

export function composerAttachments({
  attachments,
  setAttachments,
  markEditorDirty,
  setActionError,
}: {
  attachments: Attachment[];
  setAttachments: Dispatch<SetStateAction<Attachment[]>>;
  markEditorDirty: () => void;
  setActionError: (message: string | null) => void;
}) {
  function appendAttachments(items: LocalAttachmentInput[], focus?: () => void) {
    const sizeErrors = items.map((item) => attachmentSizeError(item));
    const validItems = items.filter((_, index) => !sizeErrors[index]);
    const firstSizeError = sizeErrors.find((message) => message !== null);
    if (firstSizeError) {
      setActionError(firstSizeError);
      void errorHaptic();
    }

    const available = MAX_MOBILE_ATTACHMENT_COUNT - attachments.length;
    if (available <= 0) {
      setActionError(`You can attach up to ${MAX_MOBILE_ATTACHMENT_COUNT} files.`);
      void errorHaptic();
      focus?.();
      return;
    }

    const accepted = validItems.slice(0, available);
    if (accepted.length < validItems.length) {
      setActionError(`You can attach up to ${MAX_MOBILE_ATTACHMENT_COUNT} files.`);
      void errorHaptic();
    }
    if (accepted.length === 0) {
      focus?.();
      return;
    }

    markEditorDirty();
    void selectionHaptic();
    void recordNativeFirstComposition("media");
    setAttachments((current) => [
      ...current,
      ...accepted.map((item, index) => ({
        ...item,
        localId: item.localId ?? `local-${current.length + index}-${item.uri}`,
        status: "local" as const,
        altText: "",
      })),
    ]);
    if (validItems.length === items.length && accepted.length === validItems.length) {
      setActionError(null);
    }
    focus?.();
  }

  async function pickAttachments(source: "library" | "camera") {
    try {
      const result = await pickMedia(
        source === "camera"
          ? { source, mediaTypes: ["images"] }
          : { source, mediaTypes: ["images", "videos"], multiple: true },
      );
      const items = normalizePickedAttachments(result);
      if (items.length) appendAttachments(items);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Could not open the media picker. Try again.",
      );
      void errorHaptic();
    }
  }

  function removeAttachment(localId: string) {
    markEditorDirty();
    setAttachments((current) => current.filter((item) => item.localId !== localId));
  }

  function setAttachmentAlt(localId: string, altText: string) {
    markEditorDirty();
    setAttachments((current) =>
      current.map((item) => (item.localId === localId ? { ...item, altText } : item)),
    );
  }

  function moveAttachment(index: number, delta: -1 | 1) {
    markEditorDirty();
    setAttachments((current) => {
      const target = index + delta;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function updateAttachment(localId: string, patch: Partial<Attachment>) {
    setAttachments((current) =>
      current.map((item) => (item.localId === localId ? { ...item, ...patch } : item)),
    );
  }

  async function resolveAttachments(scope: WorkspaceQueryScope, requestApi: Api) {
    const media: { mediaId: string; mimeType: string; localId: string }[] = [];
    for (const { localId, mediaId, mimeType, uri, filename, size } of attachments) {
      if (mediaId) {
        media.push({ mediaId, mimeType, localId });
        continue;
      }
      if (!uri) continue;
      if (workspaceScopeIsCurrent(scope)) updateAttachment(localId, { status: "uploading" });
      try {
        const uploaded = await uploadAttachment(
          { localId, uri, mimeType, filename, size },
          { client: requestApi, workspaceId: scope.workspaceId },
        );
        requireCurrentQueryActor(scope);
        media.push({ mediaId: uploaded, mimeType, localId });
        if (workspaceScopeIsCurrent(scope)) {
          updateAttachment(localId, { mediaId: uploaded, status: "ready" });
        }
      } catch (error) {
        if (workspaceScopeIsCurrent(scope)) updateAttachment(localId, { status: "error" });
        throw error instanceof Error ? error : new Error("Could not upload attachment");
      }
    }
    return media;
  }

  return {
    appendAttachments,
    pickFromLibrary: () => pickAttachments("library"),
    takePhoto: () => pickAttachments("camera"),
    removeAttachment,
    setAttachmentAlt,
    moveAttachment,
    resolveAttachments,
  };
}

export type ComposerAttachments = ReturnType<typeof composerAttachments>;
