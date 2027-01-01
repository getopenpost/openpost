import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, errorMessage, type Api } from "@/lib/api/client";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { closeComposer } from "@/lib/open-composer";
import {
  cacheCreatedPublication,
  invalidatePublicationData,
  type Publication,
} from "@/lib/query-cache";
import {
  queryActorScopeIsCurrent,
  requireCurrentQueryActor,
  requireCurrentQuerySession,
} from "@/lib/query-session";
import { plainReason } from "./plain-reason";
import { httpError, PostChangedError, type PersistComposer } from "./persist-composer";
import { workspaceScopeIsCurrent, type EditorMutationScope } from "./scope";
import type { ComposerDraft } from "./use-composer-draft";
import type { ComposerReadiness } from "./use-composer-readiness";

type Action = "autosave" | "save" | "delete" | "publish" | "schedule" | "next-slot";

/** A post that was handed over, so the screen can show it going out. */
export type SentPost = { id: string; action: "publish" | "schedule"; notices: string[] };

const AUTOSAVE_AFTER_MS = 1_200;
const AUTOSAVE_RETRY_MS = 15_000;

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
  autosave,
  captureScope,
  persist,
  readiness,
  setActionError,
  onClosed,
  onSent,
}: {
  draft: ComposerDraft;
  /** There is something to save, and saving it in the background surprises nobody. */
  autosave: boolean;
  captureScope: () => EditorMutationScope;
  persist: PersistComposer;
  readiness: ComposerReadiness;
  setActionError: (message: string | null) => void;
  /** The edits reached the server, or the draft is gone. */
  onClosed: () => void;
  onSent: (post: SentPost) => void;
}) {
  const queryClient = useQueryClient();
  const running = useRef<Action | null>(null);
  const [waiting, setWaiting] = useState<Omit<DeliveryRequest, "scope"> | null>(null);
  const [failure, setFailure] = useState<"changed" | "failed" | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const canUpdateScreen = (scope: EditorMutationScope) =>
    mounted.current && workspaceScopeIsCurrent(scope);

  function invalidate(action: Action, scope: EditorMutationScope, saved?: Publication) {
    if (action === "next-slot" || !queryActorScopeIsCurrent(scope)) return;
    const publicationId = scope.publicationId || saved?.id;
    if (saved && !scope.publicationId)
      cacheCreatedPublication(queryClient, scope.workspaceId, saved);
    const delivery = action === "publish" || action === "schedule";
    void invalidatePublicationData(queryClient, {
      workspaceId: scope.workspaceId,
      ...(publicationId ? { publicationId } : {}),
      activities: delivery ? [scope.originalActivity, "scheduled"] : [scope.originalActivity],
      calendar: delivery || scope.originalCalendarEntry,
    });
  }

  async function save(scope: EditorMutationScope, requestApi: Api, when?: Date) {
    const saving = persist(scope, requestApi, when);
    const edits = draft.editCount();
    const result = await saving;
    if (canUpdateScreen(scope)) draft.markSaved(edits);
    return result;
  }

  async function submit(
    action: "publish" | "schedule",
    scope: EditorMutationScope,
    requestApi: Api,
    when?: Date,
  ) {
    if (action === "schedule" && !when && !draft.scheduledAt) throw new Error("Pick a time first");
    const { publication, mediaIds } = await save(scope, requestApi, when);
    await readiness.requireDeliveryReadiness(scope, requestApi, mediaIds, publication);
    const { error, response } = await requestApi.POST(
      action === "publish" ? "/publications/{id}/publish-now" : "/publications/{id}/schedule",
      {
        params: { path: { id: publication.id } },
        body: { expected_revision: publication.revision },
      },
    );
    const message = action === "publish" ? "Could not publish" : "Could not schedule";
    if (error) throw await httpError(response, message, error);
    requireCurrentQueryActor(scope);
    return publication;
  }

  const mutation = useMutation({
    mutationFn: async ({
      action,
      scope,
      when,
    }: DeliveryRequest): Promise<{ saved?: Publication; slot?: Date }> => {
      requireCurrentQuerySession(scope);
      const requestApi = api();
      switch (action) {
        case "autosave":
        case "save":
          return { saved: (await save(scope, requestApi)).publication };
        case "next-slot":
          return { slot: await loadNextSlot(requestApi, scope) };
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
          return {};
        }
        default:
          return { saved: await submit(action, scope, requestApi, when) };
      }
    },
    onMutate: () => setWaiting(null),
    onSuccess: ({ saved, slot }, { action, scope, onSlot }) => {
      invalidate(action, scope, saved);
      if (!canUpdateScreen(scope)) return;
      setFailure(null);
      if (action === "autosave") {
        setActionError(null);
        return;
      }
      if (action === "next-slot") {
        if (slot) onSlot?.(slot);
        return;
      }
      onClosed();
      if (action === "save" || action === "delete") {
        closeComposer();
        return;
      }
      void successHaptic();
      onSent({
        id: saved?.id ?? scope.publicationId,
        action,
        notices:
          action === "publish"
            ? [...new Set(readiness.selectedNotices("published").map((notice) => notice.text))]
            : [],
      });
    },
    onError: (error, { scope, action }) => {
      invalidate(action, scope);
      if (!canUpdateScreen(scope)) return;
      setActionError(plainReason(error));
      if (action !== "next-slot")
        setFailure(error instanceof PostChangedError ? "changed" : "failed");
      if (action !== "delete" && action !== "autosave") void errorHaptic();
    },
    onSettled: () => {
      running.current = null;
    },
  });

  function start(request: Omit<DeliveryRequest, "scope">) {
    running.current = request.action;
    mutation.mutate({ ...request, scope: captureScope() });
  }

  function run(
    action: Exclude<Action, "delete">,
    { onSlot, when }: Pick<DeliveryRequest, "onSlot" | "when"> = {},
  ) {
    if (running.current === "autosave") {
      // It needs the revision that save is about to return.
      if (action !== "autosave") setWaiting({ action, onSlot, when });
      return;
    }
    if (running.current) return;
    // Trying again in the background keeps the last reason on the screen until it works.
    if (action !== "autosave") setActionError(null);
    start({ action, onSlot, when });
  }

  const runWaiting = useEffectEvent(() => {
    if (waiting && !running.current) start(waiting);
  });
  useEffect(() => runWaiting(), [waiting, mutation.isPending]);

  const saveInBackground = useEffectEvent(() => run("autosave"));
  const autosaving = autosave && !mutation.isPending && !waiting && failure !== "changed";
  useEffect(() => {
    if (!autosaving) return;
    const timer = setTimeout(
      () => saveInBackground(),
      failure ? AUTOSAVE_RETRY_MS : AUTOSAVE_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, [
    autosaving,
    failure,
    draft.body,
    draft.scheduledAt,
    draft.selectedAccounts,
    draft.canonicalTextEdits,
    draft.annotatedRenditionEdits,
    draft.trackedLinks,
    draft.imageChoices,
    draft.attachments,
  ]);

  const active = mutation.isPending ? mutation.variables.action : null;
  return {
    run,
    async deleteDraft() {
      if (running.current) throw new Error("A post action is already running.");
      if (!draft.snapshot.id) {
        onClosed();
        closeComposer();
        return;
      }
      running.current = "delete";
      setActionError(null);
      await mutation.mutateAsync({ action: "delete", scope: captureScope() });
    },
    /** What someone asked for and is waiting on. Saving in the background is not that. */
    pending: waiting?.action ?? (active === "autosave" ? null : active),
    saving: active === "autosave" || active === "save",
    failure,
  };
}
