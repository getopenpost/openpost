import { useEffect, useRef, useState } from "react";
import type { PostTextValue } from "@openpost/platform-text/mentions";
import type { AccountImageChoice } from "@/components/account-image-fit";
import type { Publication } from "@/lib/query-cache";
import type { RenditionTextEdits } from "@/lib/publication-renditions";
import type { PendingAttachment } from "@/lib/media";
import { anchoredTrackedLinks } from "@/lib/tracked-links";
import type { Attachment } from "./attachments";
import { carryEdits } from "./carry-edits";
import type { KeptEdits } from "./kept-edits";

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

type ComposerTextEdits = {
  canonicalTextEdits: Record<string, PostTextValue>;
  trackedLinks: KeptEdits["trackedLinks"];
  renditionTextEdits: Record<string, RenditionTextEdits>;
  annotatedRenditionEdits: Record<string, Record<string, PostTextValue>>;
};
type CarriedEdits = keyof ComposerTextEdits;
const NO_TEXT_EDITS: ComposerTextEdits = {
  canonicalTextEdits: {},
  trackedLinks: {},
  renditionTextEdits: {},
  annotatedRenditionEdits: {},
};

export function useComposerDraft(
  publication: Publication,
  initialPendingAttachments: readonly PendingAttachment[],
  /** Edits from an earlier visit that were never saved, made on this same revision. */
  kept: KeptEdits | null = null,
) {
  const hasInitialAttachments = initialPendingAttachments.length > 0;
  const editorDirty = useRef(kept !== null);
  const [edited, setEdited] = useState(kept !== null);
  const edits = useRef(0);
  const acceptedRevision = useRef(publication.revision);
  const generation = useRef<AbortController | null>(null);
  const [snapshot, setSnapshot] = useState(publication);
  const [body, setBody] = useState(() => kept?.body ?? bodyFromPublication(publication));
  const [canonicalTextEdits, setCanonicalTextEdits] = useState<Record<string, PostTextValue>>(
    () => kept?.canonicalTextEdits ?? {},
  );
  const [annotatedRenditionEdits, setAnnotatedRenditionEdits] = useState<
    Record<string, Record<string, PostTextValue>>
  >(() => kept?.annotatedRenditionEdits ?? {});
  const [trackedLinks, setTrackedLinks] = useState(
    () => kept?.trackedLinks ?? anchoredTrackedLinks(publication),
  );
  const [scheduledAt, setScheduledAt] = useState<Date | null>(() => {
    const time = kept ? kept.scheduledAt : publication.scheduled_at;
    return time ? new Date(time) : null;
  });
  const [selectedSocialSetId, setSelectedSocialSetId] = useState(
    kept?.selectedSocialSetId ?? publication.social_set_id ?? "",
  );
  const [selectionTouched, setSelectionTouched] = useState(
    kept?.selectionTouched ?? (publication.renditions?.length ?? 0) > 0,
  );
  const [selectedAccounts, setSelectedAccounts] = useState<Set<string>>(() =>
    kept ? new Set(kept.selectedAccounts) : selectedAccountsFromPublication(publication),
  );
  const [renditionTextEdits, setRenditionTextEdits] = useState<Record<string, RenditionTextEdits>>(
    () => kept?.renditionTextEdits ?? {},
  );
  const [imageChoices, setImageChoices] = useState<Record<string, AccountImageChoice>>({});
  const [attachments, setAttachments] = useState<Attachment[]>(() => [
    ...(kept?.attachments ?? attachmentsFromPublication(publication)),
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

  function acceptSnapshot(next: Publication, previous: Publication = snapshot) {
    acceptedRevision.current = next.revision;
    setSnapshot(next);
    const carry =
      <K extends CarriedEdits>(name: K) =>
      (current: ComposerTextEdits[K]) =>
        carryEdits(previous, next, { ...NO_TEXT_EDITS, [name]: current })[name];
    setCanonicalTextEdits(carry("canonicalTextEdits"));
    setTrackedLinks(carry("trackedLinks"));
    setRenditionTextEdits(carry("renditionTextEdits"));
    setAnnotatedRenditionEdits(carry("annotatedRenditionEdits"));
  }

  useEffect(() => {
    if (editorDirty.current || hasInitialAttachments) return;
    // A read that left before the last save would put older words back on the screen.
    if (publication.revision < acceptedRevision.current) return;
    const known = publication.revision === acceptedRevision.current;
    acceptedRevision.current = publication.revision;
    // Refresh all authored fields with the same response as the revision.
    setSnapshot(publication);
    // These are the words on the screen already. Setting them again would move the cursor.
    if (known) return;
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
    edits.current += 1;
    setEdited(true);
    if (generation.current?.signal !== acceptedGeneration) generation.current?.abort();
    generation.current = null;
  }

  /** Everything up to `count` reached the server. Words typed since then are still unsaved. */
  function markSaved(count: number) {
    if (edits.current !== count) return;
    editorDirty.current = false;
    setEdited(false);
  }

  return {
    snapshot,
    acceptSnapshot,
    editCount: () => edits.current,
    markSaved,
    /** Files still on this phone count, such as photos shared from another app. */
    unsaved: edited || attachments.some((item) => !item.mediaId),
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
