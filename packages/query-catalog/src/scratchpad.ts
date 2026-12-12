import type { components } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, queryStaleTime } from "./policies";

export type ScratchpadItem = components["schemas"]["ScratchpadItem"];
export type ScratchpadPage = components["schemas"]["ScratchpadPage"];
export const scratchpadKey = (workspaceId: string) =>
  openPostWorkspaceKey(workspaceId, "scratchpad");

export function scratchpadQueryOptions(
  read: (
    query: { workspace_id: string; limit: number; offset: number },
    signal: AbortSignal,
  ) => Promise<ScratchpadPage>,
  workspaceId: string,
) {
  const queryKey = scratchpadKey(workspaceId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: async ({ signal }: QueryFunctionContext<typeof queryKey>) => {
      const items = new Map<string, ScratchpadItem>();
      let offset = 0;
      // Dates and references are projections of the same workspace inventory.
      while (true) {
        const page = await read({ workspace_id: workspaceId, limit: 200, offset }, signal);
        for (const item of page.items ?? []) if (!items.has(item.id)) items.set(item.id, item);
        offset += page.items?.length ?? 0;
        if (!page.items?.length || offset >= page.total) return Array.from(items.values());
      }
    },
  };
}
