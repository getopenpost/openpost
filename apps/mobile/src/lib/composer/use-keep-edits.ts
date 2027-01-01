import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState } from "react-native";
import { forgetKeptEdits, keepEdits, keptEditsScope } from "./kept-edits";
import type { ComposerDraft } from "./use-composer-draft";

const KEEP_AFTER_MS = 300;

/** Keeps unsaved edits on this phone, so closing the app in the middle of a sentence loses nothing. */
export function useKeepEdits(publicationId: string, draft: ComposerDraft) {
  const [scope] = useState(() => keptEditsScope(publicationId));
  const closed = useRef(false);
  const keep = useEffectEvent(() => {
    const { revision } = draft.snapshot;
    if (closed.current || !draft.hasUnsavedChanges() || revision === undefined) return;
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
  });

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

  /** Call once the edits are saved or thrown away. */
  return function forget() {
    closed.current = true;
    void forgetKeptEdits(scope);
  };
}
