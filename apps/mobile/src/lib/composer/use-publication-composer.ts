import { useState } from "react";
import { takePendingAttachments } from "@/lib/share";
import {
  isPublicationDestination,
  reconcileDestinationSelection,
} from "@/lib/destination-selection";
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
  const defaultSet = socialSets.data?.find((set) => set.is_default) ?? socialSets.data?.[0];
  const defaultIds =
    defaultSet?.accounts?.map((row) => row.social_account_id) ??
    accounts.data?.filter(isPublicationDestination).map((account) => account.id) ??
    [];
  const activeAccounts = selectionTouched ? selectedAccounts : new Set(defaultIds);
  const activeSocialSetId = selectionTouched
    ? selectedSocialSetId
    : (defaultSet?.id ?? selectedSocialSetId);
  const destinationIds =
    accounts.data === undefined
      ? [...activeAccounts]
      : reconcileDestinationSelection(activeAccounts, accounts.data, snapshot.renditions)
          .selectable;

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
    destinationCount: activeAccounts.size,
    captureScope,
    persist,
    readiness,
    setActionError,
  });
  const generation = useComposerGeneration(
    draft,
    activeAccounts,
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
      activeAccounts,
      activeSocialSetId,
      toggleAccount,
      applySocialSet,
    },
  };
}
