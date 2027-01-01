import { useEffect, useRef, useState } from "react";
import type { PostTextValue } from "@openpost/platform-text/mentions";
import type { AccountImageChoice } from "@/components/account-image-fit";
import type { Publication } from "@/lib/query-cache";
import type { RenditionTextEdits } from "@/lib/publication-renditions";
import type { PendingAttachment } from "@/lib/media";
import { anchoredTrackedLinks } from "@/lib/tracked-links";
import type { Attachment } from "./attachments";

function attachmentsFromPublication(pub: Publication): Attachment[] {
  return (pub.segments?.[0]?.media ?? pub.media ?? []).map((media) => ({
    localId: `remote-${media.id}`,
    mediaId: media.id,
    uri: media.url,
    mimeType: media.mime_type ?? "image/jpeg",
    filename: media.original_filename ?? media.id,
    size: media.size ?? null,
    status: "ready" as const,
    altText: media.alt_text ?? "",
  }));
}

function bodyFromPublication(pub: Publication): string {
  return (
    pub.segments?.[0]?.body ??
    pub.source_text ??
    pub.renditions?.find((rendition) => rendition.body)?.body ??
    ""
  );
}

function selectedAccountsFromPublication(pub: Publication): Set<string> {
  return new Set(
    (pub.renditions ?? []).map((rendition) => rendition.social_account_id).filter(Boolean),
  );
}

export function useComposerDraft(
  publication: Publication,
  initialPendingAttachments: readonly PendingAttachment[],
) {
  const hasInitialAttachments = initialPendingAttachments.length > 0;
  const editorDirty = useRef(false);
  const generation = useRef<AbortController | null>(null);
  const [snapshot, setSnapshot] = useState(publication);
  const [body, setBody] = useState(() => bodyFromPublication(publication));
  const [canonicalTextEdits, setCanonicalTextEdits] = useState<Record<string, PostTextValue>>({});
  const [annotatedRenditionEdits, setAnnotatedRenditionEdits] = useState<
    Record<string, Record<string, PostTextValue>>
  >({});
  const [trackedLinks, setTrackedLinks] = useState(() => anchoredTrackedLinks(publication));
  const [scheduledAt, setScheduledAt] = useState<Date | null>(
    publication.scheduled_at ? new Date(publication.scheduled_at) : null,
  );
  const [selectedSocialSetId, setSelectedSocialSetId] = useState(publication.social_set_id ?? "");
  const [selectionTouched, setSelectionTouched] = useState(
    (publication.renditions?.length ?? 0) > 0,
  );
  const [selectedAccounts, setSelectedAccounts] = useState<Set<string>>(() =>
    selectedAccountsFromPublication(publication),
  );
  const [renditionTextEdits, setRenditionTextEdits] = useState<Record<string, RenditionTextEdits>>(
    {},
  );
  const [imageChoices, setImageChoices] = useState<Record<string, AccountImageChoice>>({});
  const [attachments, setAttachments] = useState<Attachment[]>(() => [
    ...attachmentsFromPublication(publication),
    ...initialPendingAttachments.map((pending) => ({
      localId: pending.localId,
      uri: pending.uri,
      mimeType: pending.mimeType,
      filename: pending.filename,
      size: pending.size,
      status: "local" as const,
      altText: "",
    })),
  ]);

  function acceptSnapshot(next: Publication) {
    setSnapshot(next);
  }

  useEffect(() => {
    if (editorDirty.current || hasInitialAttachments) return;
    // Refresh all authored fields with the same response as the revision.
    setSnapshot(publication);
    setBody(bodyFromPublication(publication));
    setScheduledAt(publication.scheduled_at ? new Date(publication.scheduled_at) : null);
    setSelectedSocialSetId(publication.social_set_id ?? "");
    setSelectionTouched((publication.renditions?.length ?? 0) > 0);
    setSelectedAccounts(selectedAccountsFromPublication(publication));
    setRenditionTextEdits({});
    setCanonicalTextEdits({});
    setAnnotatedRenditionEdits({});
    setTrackedLinks(anchoredTrackedLinks(publication));
    setImageChoices({});
    setAttachments((current) => [
      ...attachmentsFromPublication(publication),
      ...current.filter((attachment) => !attachment.mediaId),
    ]);
  }, [publication, hasInitialAttachments]);

  function beginGeneration(mode: "automatic" | "manual") {
    if (mode === "automatic" && editorDirty.current) return null;
    generation.current?.abort();
    generation.current = new AbortController();
    return generation.current.signal;
  }

  function markEditorDirty(acceptedGeneration?: AbortSignal) {
    editorDirty.current = true;
    if (generation.current?.signal !== acceptedGeneration) generation.current?.abort();
    generation.current = null;
  }

  return {
    snapshot,
    acceptSnapshot,
    beginGeneration,
    markEditorDirty,
    hasUnsavedChanges: () => editorDirty.current,
    body,
    setBody,
    scheduledAt,
    setScheduledAt,
    selectedSocialSetId,
    setSelectedSocialSetId,
    selectionTouched,
    setSelectionTouched,
    selectedAccounts,
    setSelectedAccounts,
    canonicalTextEdits,
    setCanonicalTextEdits,
    renditionTextEdits,
    setRenditionTextEdits,
    annotatedRenditionEdits,
    setAnnotatedRenditionEdits,
    trackedLinks,
    setTrackedLinks,
    imageChoices,
    setImageChoices,
    attachments,
    setAttachments,
  };
}

export type ComposerDraft = ReturnType<typeof useComposerDraft>;
