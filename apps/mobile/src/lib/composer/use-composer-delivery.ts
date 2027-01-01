import { useEffect, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { Alert } from "react-native";
import { api, errorMessage, type Api } from "@/lib/api/client";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { invalidatePublicationData } from "@/lib/query-cache";
import {
  queryActorScopeIsCurrent,
  requireCurrentQueryActor,
  requireCurrentQuerySession,
} from "@/lib/query-session";
import { httpError, type PersistComposer } from "./persist-composer";
import { workspaceScopeIsCurrent, type EditorMutationScope } from "./scope";
import type { ComposerDraft } from "./use-composer-draft";
import type { ComposerReadiness } from "./use-composer-readiness";

type Action = "save" | "delete" | "publish" | "schedule" | "queue" | "next-slot";

type DeliveryRequest = {
  action: Action;
  scope: EditorMutationScope;
  onSlot?: (date: Date) => void;
  /** The time shown to the person, when it is newer than the draft's own. */
  when?: Date;
};

async function loadNextSlot(requestApi: Api, scope: EditorMutationScope) {
  const { data, error, response } = await requestApi.GET("/posting-schedules/next-slot", {
    params: { query: { workspace_id: scope.workspaceId } },
  });
  if (error || !data) throw new Error(errorMessage(response, "No slot found", error));
  requireCurrentQueryActor(scope);
  return new Date(data.slot_time);
}

export function useComposerDelivery({
  draft,
  destinationCount,
  captureScope,
  persist,
  readiness,
  setActionError,
  onClosed,
}: {
  draft: ComposerDraft;
  destinationCount: number;
  captureScope: () => EditorMutationScope;
  persist: PersistComposer;
  readiness: ComposerReadiness;
  setActionError: (message: string | null) => void;
  /** The edits reached the server, or the draft is gone. */
  onClosed: () => void;
}) {
  const queryClient = useQueryClient();
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const canUpdateScreen = (scope: EditorMutationScope) =>
    mounted.current && workspaceScopeIsCurrent(scope);

  function invalidate(action: Action, scope: EditorMutationScope) {
    if (action === "next-slot" || !queryActorScopeIsCurrent(scope)) return;
    const delivery = action === "queue" || action === "publish" || action === "schedule";
    void invalidatePublicationData(queryClient, {
      workspaceId: scope.workspaceId,
      publicationId: scope.publicationId,
      activities: delivery ? [scope.originalActivity, "scheduled"] : [scope.originalActivity],
      calendar: delivery || scope.originalCalendarEntry,
    });
  }

  async function submit(
    action: "publish" | "schedule" | "queue",
    scope: EditorMutationScope,
    requestApi: Api,
    when?: Date,
  ) {
    if (action === "schedule" && !when && !draft.scheduledAt) throw new Error("Pick a time first");
    let slot = when;
    if (action === "queue") {
      if (!destinationCount) throw new Error("Choose at least one destination");
      // The editor keeps saying "Next open slot" when this fails, because nothing was queued.
      slot = await loadNextSlot(requestApi, scope);
    }
    const { publication, mediaIds } = await persist(scope, requestApi, slot);
    await readiness.requireDeliveryReadiness(scope, requestApi, mediaIds, publication);
    const { error, response } = await requestApi.POST(
      action === "publish" ? "/publications/{id}/publish-now" : "/publications/{id}/schedule",
      {
        params: { path: { id: scope.publicationId } },
        body: { expected_revision: publication.revision ?? 0 },
      },
    );
    const message =
      action === "publish"
        ? "Could not publish"
        : action === "queue"
          ? "Could not queue post"
          : "Could not schedule";
    if (error) throw await httpError(response, message, error);
    requireCurrentQueryActor(scope);
  }

  const mutation = useMutation({
    mutationFn: async ({ action, scope, when }: DeliveryRequest) => {
      requireCurrentQuerySession(scope);
      const requestApi = api();
      switch (action) {
        case "save":
          await persist(scope, requestApi);
          return;
        case "next-slot":
          return loadNextSlot(requestApi, scope);
        case "delete": {
          const { error, response } = await requestApi.DELETE("/publications/{id}", {
            params: {
              path: { id: scope.publicationId },
              query: {
                confirm: true,
                expected_revision: draft.snapshot.revision ?? 0,
              },
            },
          });
          if (error) throw await httpError(response, "Could not delete", error);
          requireCurrentQueryActor(scope);
          return;
        }
        default:
          await submit(action, scope, requestApi, when);
      }
    },
    onSuccess: (slot, { action, scope, onSlot }) => {
      invalidate(action, scope);
      if (!canUpdateScreen(scope)) return;
      if (action === "next-slot") {
        if (slot) {
          draft.markEditorDirty();
          onSlot?.(slot);
        }
        return;
      }
      onClosed();
      if (action !== "save" && action !== "delete") void successHaptic();
      router.back();
      if (action === "publish") {
        const messages = [
          ...new Set(readiness.selectedNotices("published").map((notice) => notice.text)),
        ];
        if (messages.length) Alert.alert("Published", messages.join("\n\n"));
      }
    },
    onError: (error, { scope, action }) => {
      invalidate(action, scope);
      if (!canUpdateScreen(scope)) return;
      setActionError(error.message);
      if (action !== "delete") void errorHaptic();
    },
    onSettled: () => {
      running.current = false;
    },
  });

  function run(
    action: Exclude<Action, "delete">,
    { onSlot, when }: Pick<DeliveryRequest, "onSlot" | "when"> = {},
  ) {
    if (running.current) return;
    running.current = true;
    setActionError(null);
    mutation.mutate({ action, scope: captureScope(), onSlot, when });
  }

  return {
    run,
    async deleteDraft() {
      if (running.current) throw new Error("A post action is already running.");
      running.current = true;
      setActionError(null);
      await mutation.mutateAsync({ action: "delete", scope: captureScope() });
    },
    pending: mutation.isPending ? mutation.variables.action : null,
  };
}
