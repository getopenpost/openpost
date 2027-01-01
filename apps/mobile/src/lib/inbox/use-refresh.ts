import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { apiRequestIdentityIsCurrent, captureApiRequestIdentity } from "../api/client";
import { mobileInboxAPI, queueInboxRefresh } from "./api";
import { useInboxActive } from "./lifecycle";
import { refreshInbox } from "./refresh";

export function useInboxRefresh({
  workspaceId,
  view,
  viewKey,
  canEdit,
  reloadStored,
}: {
  workspaceId: string;
  view: "chats" | "comments";
  viewKey: string;
  canEdit: boolean;
  reloadStored(): Promise<unknown>;
}) {
  const active = useInboxActive();
  const queryClient = useQueryClient();
  const controller = useRef<AbortController | undefined>(undefined);
  const [state, setState] = useState<{
    key: string;
    busy: boolean;
    notice?: string;
    signal?: AbortSignal;
  }>({
    key: viewKey,
    busy: false,
  });
  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = undefined;
    },
    [workspaceId, viewKey, active, canEdit],
  );
  const refresh = useCallback(async () => {
    if (!active || controller.current) return;
    const run = new AbortController();
    controller.current = run;
    const identity = captureApiRequestIdentity();
    setState({ key: viewKey, busy: true, signal: run.signal });
    try {
      const notice = await refreshInbox({
        canEdit,
        workspaceId,
        api: mobileInboxAPI,
        queryClient,
        signal: run.signal,
        queue: (signal) => queueInboxRefresh(workspaceId, view, signal),
        reloadStored,
      });
      if (!run.signal.aborted && apiRequestIdentityIsCurrent(identity))
        setState({ key: viewKey, busy: false, notice });
    } catch (error) {
      if (!run.signal.aborted && apiRequestIdentityIsCurrent(identity))
        setState({
          key: viewKey,
          busy: false,
          notice:
            error instanceof Error
              ? `Could not refresh. ${error.message}`
              : "Could not refresh. Try again.",
        });
    } finally {
      if (controller.current === run) controller.current = undefined;
      setState((state) => (state.signal === run.signal ? { ...state, busy: false } : state));
    }
  }, [active, canEdit, workspaceId, view, viewKey, queryClient, reloadStored]);
  return {
    refresh,
    refreshing: active && state.key === viewKey && state.busy && !state.signal?.aborted,
    notice: state.key === viewKey ? state.notice : undefined,
  };
}
