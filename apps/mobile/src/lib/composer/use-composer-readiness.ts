import { useEffect, useEffectEvent, useRef, useState } from "react";
import { api, type Api } from "@/lib/api/client";
import { getWorkspaceId } from "@/lib/api/token-store";
import {
  checkPublishReadiness,
  destinationNeedsAttention,
  destinationNotices,
  destinationProblems,
  readinessDebounceMs,
  readinessRequestSignature,
  resolveDestinationCapabilities,
  type ResolvedDestinationCapability,
} from "@/lib/destination-readiness";
import { platformLabel } from "@/lib/format";
import { publicationReadinessSegments } from "@/lib/publication-content";
import { renditionReadinessSegments } from "@/lib/publication-image-choices";
import { mobileRenditionInput } from "@/lib/publication-renditions";
import type { useAccounts } from "@/lib/queries";
import { projectTrackedLinks, trackedLinksForSave } from "@/lib/tracked-links";
import { captureWorkspaceQueryScope, requireCurrentQuerySession } from "@/lib/query-session";
import { workspaceScopeIsCurrent, type EditorMutationScope } from "./scope";
import type { ComposerDraft } from "./use-composer-draft";

export function useComposerReadiness(
  draft: ComposerDraft,
  accounts: ReturnType<typeof useAccounts>["data"],
  selectableAccountIds: string[],
) {
  const {
    snapshot,
    body,
    canonicalTextEdits,
    attachments,
    annotatedRenditionEdits,
    renditionTextEdits,
    imageChoices,
  } = draft;
  const [capabilities, setCapabilities] = useState<Record<string, ResolvedDestinationCapability>>(
    {},
  );
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const lastSignature = useRef<string | null>(null);

  function selectedImageIDs(accountId: string, resolvedProfile?: string, baseline = snapshot) {
    const profile =
      baseline.renditions?.find((r) => r.social_account_id === accountId)?.output_profile ||
      resolvedProfile ||
      capabilities[accountId]?.output_profile;
    return Object.fromEntries(
      Object.values(imageChoices)
        .filter(
          (choice) =>
            choice.accountId === accountId && choice.selected && choice.profile === profile,
        )
        .map((choice) => [choice.originalId, choice.prepared.id]),
    );
  }

  function computeReadinessInput(
    firstSegmentMediaIds: string[],
    accountIds = [...selectableAccountIds].sort(),
    baseline = snapshot,
  ) {
    const segments = publicationReadinessSegments(
      baseline,
      body,
      firstSegmentMediaIds,
      canonicalTextEdits,
    );
    const trackedLinks = Object.values(
      trackedLinksForSave({ ...draft, snapshot: baseline }, accountIds),
    );
    const accountSegments = Object.fromEntries(
      accountIds.map((accountId) => {
        const stored = baseline.renditions?.find((item) => item.social_account_id === accountId);
        const strategy =
          stored?.segments?.length === 1 && (baseline.segments?.length ?? 0) > 1
            ? "join"
            : (capabilities[accountId]?.segment_strategy ?? "preserve");
        const input = mobileRenditionInput(
          baseline,
          accountId,
          renditionTextEdits[accountId],
          attachments,
          annotatedRenditionEdits[accountId],
          strategy,
          selectedImageIDs(accountId, undefined, baseline),
        );
        const output = renditionReadinessSegments(
          baseline,
          input,
          segments,
          strategy,
          accounts?.find((account) => account.id === accountId),
        );
        return [
          accountId,
          // Limits apply to the short links this account publishes. Joined threads keep
          // the original text here because their offsets belong to separate sources.
          output.length === trackedLinks.length
            ? output.map((segment, index) =>
                projectTrackedLinks(
                  segment,
                  trackedLinks[index].filter((link) => link.account_id === accountId),
                ),
              )
            : output,
        ];
      }),
    );
    return { accountIds, segments, accountSegments };
  }

  const queueReadinessCheck = useEffectEvent(() => {
    const workspaceId = getWorkspaceId();
    if (!workspaceId || !selectableAccountIds.length) return;
    const input = computeReadinessInput(
      attachments.flatMap((item) => (item.mediaId ? [item.mediaId] : [])),
    );
    const signature = readinessRequestSignature(input);
    if (signature === lastSignature.current) return;
    const scope = captureWorkspaceQueryScope(workspaceId);
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && workspaceScopeIsCurrent(scope);
    const timer = setTimeout(async () => {
      try {
        const resolved = await resolveDestinationCapabilities(api(), input, controller.signal);
        if (!isCurrent()) return;
        lastSignature.current = signature;
        setCapabilities(resolved);
        setReadinessError(null);
      } catch {
        if (isCurrent()) setReadinessError("Could not check destination readiness");
      }
    }, readinessDebounceMs());
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  });

  const accountKey = selectableAccountIds.join(",");
  const mediaKey = attachments.map((item) => `${item.localId}:${item.mediaId ?? ""}`).join(",");
  useEffect(
    () => queueReadinessCheck(),
    [
      accountKey,
      mediaKey,
      retryCount,
      snapshot,
      body,
      imageChoices,
      renditionTextEdits,
      annotatedRenditionEdits,
      canonicalTextEdits,
      draft.trackedLinks,
    ],
  );

  function retryReadiness() {
    lastSignature.current = null;
    setRetryCount((count) => count + 1);
  }

  async function requireDeliveryReadiness(
    scope: EditorMutationScope,
    requestApi: Api,
    firstSegmentMediaIds: string[],
    saved: ComposerDraft["snapshot"],
  ) {
    requireCurrentQuerySession(scope);
    const result = await checkPublishReadiness(
      requestApi,
      computeReadinessInput(firstSegmentMediaIds, undefined, saved),
    );
    requireCurrentQuerySession(scope);
    if (result.state === "ready") return;
    const owner = selectableAccountIds.find((id) => {
      const capability = readinessByAccount[id];
      return capability && destinationProblems(capability).includes(result.message);
    });
    const platform = accounts?.find((account) => account.id === owner)?.platform;
    throw new Error(platform ? `${platformLabel(platform)}: ${result.message}` : result.message);
  }

  const readinessByAccount = Object.fromEntries(
    selectableAccountIds.flatMap((id) =>
      capabilities[id] ? [[id, capabilities[id]] as const] : [],
    ),
  );
  const attentionCount = Object.values(readinessByAccount).filter(destinationNeedsAttention).length;

  function selectedNotices(placement: "publish" | "published") {
    return selectableAccountIds.flatMap((accountId) => {
      const capability = readinessByAccount[accountId];
      if (!capability) return [];
      const stored = snapshot.renditions?.find((r) => r.social_account_id === accountId)?.settings;
      return destinationNotices(capability, placement, stored);
    });
  }

  return {
    readinessByAccount,
    readinessError: selectableAccountIds.length ? readinessError : null,
    attentionCount,
    computeReadinessInput,
    selectedImageIDs,
    requireDeliveryReadiness,
    retryReadiness,
    selectedNotices,
  };
}

export type ComposerReadiness = ReturnType<typeof useComposerReadiness>;
