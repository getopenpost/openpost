import { useState, useSyncExternalStore } from "react";
import { takePendingAttachments } from "@/lib/share";
import { publicationDestinations } from "@/lib/destination-selection";
import type { useAccounts, useSocialSets } from "@/lib/queries";
import type { Publication } from "@/lib/query-cache";
import { getQueryOnline, subscribeQueryOnline } from "@/lib/query-lifecycle";
import { composerAttachments } from "./attachments";
import { savesItself } from "./composer-state";
import { keptEditsKey } from "./new-post";
import { composerPersistence, type DraftCreation } from "./persist-composer";
import { captureEditorMutationScope, publicationActivity } from "./scope";
import { type SentPost, useComposerDelivery } from "./use-composer-delivery";
import { type ComposerDraft, useComposerDraft } from "./use-composer-draft";
import { useComposerGeneration } from "./use-composer-generation";
import { useComposerReadiness } from "./use-composer-readiness";
import type { KeptEdits } from "./kept-edits";
import { useKeepEdits } from "./use-keep-edits";

export function usePublicationComposer({
  publication,
  accounts,
  socialSets,
  buildOnOpen,
  celebrateOnOpen,
  kept,
  onSent,
}: {
  publication: Publication;
  accounts: ReturnType<typeof useAccounts>;
  socialSets: ReturnType<typeof useSocialSets>;
  buildOnOpen: boolean;
  celebrateOnOpen: boolean;
  kept: KeptEdits | null;
  onSent: (post: SentPost) => void;
}) {
  const [sharedAttachments] = useState(takePendingAttachments);
  const [actionError, setActionError] = useState<string | null>(null);
  const edited = useComposerDraft(publication, sharedAttachments, kept);
  const draft: ComposerDraft = {
    ...edited,
    markEditorDirty(generation) {
      // A refusal was about the post as it stood. Editing it makes room for another try.
      setActionError(null);
      edited.markEditorDirty(generation);
    },
  };
  const online = useSyncExternalStore(subscribeQueryOnline, getQueryOnline);
  const [creation] = useState<{ current: DraftCreation | null }>(() => ({ current: null }));
  const keptEdits = useKeepEdits(keptEditsKey(draft.snapshot), draft);
  const { snapshot, selectionTouched, selectedAccounts, selectedSocialSetId, markEditorDirty } =
    draft;
  const destinations = publicationDestinations(
    accounts.data,
    socialSets.data,
    selectionTouched ? selectedAccounts : null,
    selectedSocialSetId,
    snapshot.renditions,
  );
  const { selectedIds, selectable: destinationIds } = destinations;

  function applySocialSet(setId: string, ids: string[]) {
    markEditorDirty();
    draft.setSelectedAccounts(new Set(ids));
    draft.setSelectedSocialSetId(setId);
    draft.setSelectionTouched(true);
  }

  function toggleAccount(accountId: string) {
    const next = new Set(selectedIds);
    if (next.has(accountId)) next.delete(accountId);
    else next.add(accountId);
    applySocialSet("", [...next]);
  }

  function captureScope() {
    const activity = publicationActivity(snapshot.status);
    return captureEditorMutationScope(
      snapshot.id,
      activity,
      activity === "scheduled" || activity === "published",
    );
  }

  const media = composerAttachments({ ...draft, setActionError });
  const readiness = useComposerReadiness(draft, accounts.data, destinationIds);
  const persist = composerPersistence({
    draft,
    destinations,
    readiness,
    resolveAttachments: media.resolveAttachments,
    creation,
  });
  const generation = useComposerGeneration(
    draft,
    destinationIds,
    buildOnOpen,
    celebrateOnOpen,
    captureScope,
    setActionError,
  );
  const delivery = useComposerDelivery({
    draft,
    autosave:
      online && destinations.resolved && !generation.generatePost.pending && savesItself(draft),
    captureScope,
    persist,
    readiness,
    setActionError,
    onClosed: keptEdits.forget,
    onSent,
  });
  return {
    draft,
    online,
    keptEdits,
    media,
    readiness,
    delivery,
    generation,
    actionError,
    destinations: {
      selectedIds,
      resolved: destinations.resolved,
      hasMessagingOnly: destinations.hasMessagingOnly,
      hasDestinations: destinationIds.length > 0,
      activeSocialSetId: destinations.activeSetId,
      toggleAccount,
      applySocialSet,
    },
  };
}
