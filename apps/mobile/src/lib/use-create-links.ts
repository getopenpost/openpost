import {
  trackedLinkMutationCachePlan,
  type TrackedLink,
  type TrackedLinkInput,
} from "@openpost/query-catalog";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { uuid } from "expo-modules-core";
import { useRef } from "react";

import { api, errorMessage, type Api } from "./api/client";
import { currentWorkspaceId } from "./queries";
import {
  captureWorkspaceQueryScope,
  queryActorScopeIsCurrent,
  requireCurrentQueryActor,
  requireCurrentQuerySession,
  type WorkspaceQueryScope,
} from "./query-session";

export async function createTrackedLinks(
  requestApi: Api,
  scope: WorkspaceQueryScope,
  links: TrackedLinkInput[],
  requestId: string,
): Promise<TrackedLink[]> {
  requireCurrentQuerySession(scope);
  const { data, error, response } = await requestApi.POST("/workspaces/{workspace_id}/links", {
    params: { path: { workspace_id: scope.workspaceId } },
    body: { request_id: requestId, links },
  });
  if (error || !data)
    throw new Error(await errorMessage(response, "Could not create the link", error));
  requireCurrentQueryActor(scope);
  if (data.links.length !== links.length)
    throw new Error("The server did not return every link. Try again.");
  return data.links;
}

function refreshLinks(queryClient: QueryClient, scope: WorkspaceQueryScope) {
  if (!queryActorScopeIsCurrent(scope)) return;
  for (const filter of trackedLinkMutationCachePlan(scope.workspaceId).invalidate)
    void queryClient.invalidateQueries(filter);
}

/** Creates links once per distinct request, so a retry after a lost reply is safe. */
export function useCreateLinks() {
  const queryClient = useQueryClient();
  const attempts = useRef(new Map<string, string>());
  return useMutation({
    mutationFn: async ({
      links,
      scope,
    }: {
      links: TrackedLinkInput[];
      scope: WorkspaceQueryScope;
    }) => {
      const signature = JSON.stringify([scope.workspaceId, links]);
      const requestId = attempts.current.get(signature) ?? uuid.v4();
      attempts.current.set(signature, requestId);
      const created = await createTrackedLinks(api(), scope, links, requestId);
      attempts.current.delete(signature);
      return created;
    },
    onSettled: (_data, _error, { scope }) => refreshLinks(queryClient, scope),
  });
}

export const captureLinkScope = () => captureWorkspaceQueryScope(currentWorkspaceId());
