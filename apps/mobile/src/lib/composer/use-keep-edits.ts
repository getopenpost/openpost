import { useEffect, useEffectEvent, useMemo, useRef } from "react";
import { AppState } from "react-native";
import { forgetKeptEdits, keepEdits, keptEditsScope } from "./kept-edits";
import type { ComposerDraft } from "./use-composer-draft";

const KEEP_AFTER_MS = 300;

/** Keeps unsaved edits on this phone, so closing the app in the middle of a sentence loses nothing. */
export function useKeepEdits(key: string, draft: ComposerDraft) {
  const scope = useMemo(() => keptEditsScope(key), [key]);
  const keptIn = useRef(scope);
  const closed = useRef(false);
  function keepLatest() {
    const { revision } = draft.snapshot;
    const unsaved = draft.unsaved || draft.hasUnsavedChanges();
    if (closed.current || !unsaved || revision === undefined) return;
    void keepEdits(scope, {
      revision,
      body: draft.body,
      scheduledAt: draft.scheduledAt?.toISOString() ?? null,
      selectedSocialSetId: draft.selectedSocialSetId,
      selectionTouched: draft.selectionTouched,
      selectedAccounts: [...draft.selectedAccounts],
      canonicalTextEdits: draft.canonicalTextEdits,
      renditionTextEdits: draft.renditionTextEdits,
      annotatedRenditionEdits: draft.annotatedRenditionEdits,
      trackedLinks: draft.trackedLinks,
      attachments: draft.attachments,
    });
  }
  const keep = useEffectEvent(keepLatest);

  useEffect(() => {
    const timer = setTimeout(() => keep(), KEEP_AFTER_MS);
    return () => clearTimeout(timer);
  }, [
    draft.snapshot,
    draft.body,
    draft.scheduledAt,
    draft.selectedSocialSetId,
    draft.selectionTouched,
    draft.selectedAccounts,
    draft.canonicalTextEdits,
    draft.renditionTextEdits,
    draft.annotatedRenditionEdits,
    draft.trackedLinks,
    draft.attachments,
  ]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") keep();
    });
    return () => subscription.remove();
  }, []);

  // A new post gets its id with the first save. Its words move along before the old place empties.
  useEffect(() => {
    const before = keptIn.current;
    if (before === scope) return;
    keptIn.current = scope;
    keep();
    void forgetKeptEdits(before);
  }, [scope]);

  const wasUnsaved = useRef(draft.unsaved);
  useEffect(() => {
    if (wasUnsaved.current && !draft.unsaved) void forgetKeptEdits(scope);
    wasUnsaved.current = draft.unsaved;
  }, [draft.unsaved, scope]);

  return {
    /** Write the latest words down now, before the editor closes with them unsaved. */
    keepNow: () => keepLatest(),
    /** Call once the edits are saved or thrown away. */
    forget() {
      closed.current = true;
      void forgetKeptEdits(scope);
    },
  };
}
