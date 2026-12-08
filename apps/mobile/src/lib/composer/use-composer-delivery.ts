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
import { nativeTelemetry } from "@/lib/telemetry";
import { httpError, type PersistComposer } from "./persist-composer";
import { workspaceScopeIsCurrent, type EditorMutationScope } from "./scope";
import type { ComposerDraft } from "./use-composer-draft";
import type { ComposerReadiness } from "./use-composer-readiness";

type Action = "save" | "delete" | "publish" | "schedule" | "queue" | "next-slot";

type DeliveryRequest = {
  action: Action;
  scope: EditorMutationScope;
  onSlot?: (date: Date) => void;
};

async function loadNextSlot(requestApi: Api, scope: EditorMutationScope) {
  const { data, error, response } = await requestApi.GET("/posting-schedules/next-slot", {
    params: { query: { workspace_id: scope.workspaceId } },
  });
  if (error || !data) throw new Error(await errorMessage(response, "No slot found", error));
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
}: {
  draft: ComposerDraft;
  destinationCount: number;
  captureScope: () => EditorMutationScope;
  persist: PersistComposer;
  readiness: ComposerReadiness;
  setActionError: (message: string | null) => void;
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
  ) {
    const { snapshot, scheduledAt, markEditorDirty, setScheduledAt } = draft;
    if (action === "schedule" && !scheduledAt) throw new Error("Pick a time first");
    let slot: Date | undefined;
    if (action === "queue") {
      if (!destinationCount) throw new Error("Choose at least one destination");
      slot = await loadNextSlot(requestApi, scope);
      if (canUpdateScreen(scope)) {
        markEditorDirty();
        setScheduledAt(slot);
      }
    }
    const { publication, mediaIds } = await persist(scope, requestApi, slot);
    await readiness.requireDeliveryReadiness(scope, requestApi, mediaIds, publication);
    if (action !== "queue") {
      nativeTelemetry.capture(
        action === "publish" ? "publication publish requested" : "publication schedule requested",
        {
          account_count: snapshot.renditions?.length ?? 0,
          is_thread: (snapshot.segments?.length ?? 0) > 1,
        },
      );
    }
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
    mutationFn: async ({ action, scope }: DeliveryRequest) => {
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
          await submit(action, scope, requestApi);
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
      void errorHaptic();
    },
    onSettled: () => {
      running.current = false;
    },
  });

  function run(action: Action, onSlot?: (date: Date) => void) {
    if (running.current) return;
    running.current = true;
    setActionError(null);
    mutation.mutate({ action, scope: captureScope(), onSlot });
  }

  return {
    run,
    pending: mutation.isPending ? mutation.variables.action : null,
  };
}
