import { useState } from "react";
import { takePendingAttachments } from "@/lib/share";
import { publicationDestinations } from "@/lib/destination-selection";
import { selectionHaptic } from "@/lib/haptics";
import type { useAccounts, useSocialSets } from "@/lib/queries";
import type { Publication } from "@/lib/query-cache";
import { composerAttachments } from "./attachments";
import { composerPersistence } from "./persist-composer";
import { captureEditorMutationScope, publicationActivity } from "./scope";
import { useComposerDelivery } from "./use-composer-delivery";
import { useComposerDraft } from "./use-composer-draft";
import { useComposerGeneration } from "./use-composer-generation";
import { useComposerReadiness } from "./use-composer-readiness";

export function usePublicationComposer({
  publication,
  id,
  accounts,
  socialSets,
  buildOnOpen,
  celebrateOnOpen,
}: {
  publication: Publication;
  id: string;
  accounts: ReturnType<typeof useAccounts>;
  socialSets: ReturnType<typeof useSocialSets>;
  buildOnOpen: boolean;
  celebrateOnOpen: boolean;
}) {
  const [sharedAttachments] = useState(takePendingAttachments);
  const draft = useComposerDraft(publication, sharedAttachments);
  const [actionError, setActionError] = useState<string | null>(null);
  const { snapshot, selectionTouched, selectedAccounts, selectedSocialSetId, markEditorDirty } =
    draft;
  const {
    activeSetId: activeSocialSetId,
    selectedIds,
    selectable: destinationIds,
  } = publicationDestinations(
    accounts.data,
    socialSets.data,
    selectionTouched ? selectedAccounts : null,
    selectedSocialSetId,
    snapshot.renditions,
  );
  // Filtering an existing rendition out of the picker must not issue a DELETE on save.
  const activeAccounts = selectionTouched ? selectedAccounts : new Set(selectedIds);

  function applySocialSet(setId: string, ids: string[]) {
    markEditorDirty();
    void selectionHaptic();
    draft.setSelectedAccounts(new Set(ids));
    draft.setSelectedSocialSetId(setId);
    draft.setSelectionTouched(true);
  }

  function toggleAccount(accountId: string) {
    const next = new Set(activeAccounts);
    if (next.has(accountId)) next.delete(accountId);
    else next.add(accountId);
    applySocialSet("", [...next]);
  }

  function captureScope() {
    const activity = publicationActivity(snapshot.status);
    return captureEditorMutationScope(
      id,
      activity,
      activity === "scheduled" || activity === "published",
    );
  }

  const media = composerAttachments({ ...draft, setActionError });
  const readiness = useComposerReadiness(draft, accounts.data, destinationIds);
  const persist = composerPersistence({
    draft,
    destinationIds,
    activeAccounts,
    activeSocialSetId,
    readiness,
    resolveAttachments: media.resolveAttachments,
  });
  const delivery = useComposerDelivery({
    draft,
    destinationCount: destinationIds.length,
    captureScope,
    persist,
    readiness,
    setActionError,
  });
  const generation = useComposerGeneration(
    draft,
    destinationIds,
    buildOnOpen,
    celebrateOnOpen,
    captureScope,
    setActionError,
  );
  return {
    draft,
    media,
    readiness,
    delivery,
    generation,
    actionError,
    destinations: {
      selectedIds,
      hasDestinations: destinationIds.length > 0,
      activeSocialSetId,
      toggleAccount,
      applySocialSet,
    },
  };
}
