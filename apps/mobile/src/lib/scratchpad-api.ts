import { scratchpadQueryOptions, type ScratchpadItem } from "@openpost/query-catalog";
import {
  api,
  apiRequestIdentityIsCurrent,
  captureApiRequestIdentity,
  errorMessage,
  settleApiUnauthorized,
} from "./api/client";
import { queryData } from "./query-api";
import type { ScratchpadInput } from "./scratchpad";

export function scratchpadOptions(workspaceId: string) {
  return scratchpadQueryOptions(async (query, abortSignal) => {
    const page = await queryData(abortSignal, "Could not load Scratchpad", (signal) =>
      api().GET("/scratchpad", { signal, params: { query } }),
    );
    if (page.items?.some((item) => item.workspace_id !== workspaceId))
      throw new Error("These items belong to another Workspace.");
    return page;
  }, workspaceId);
}

export async function writeScratchpad(input: ScratchpadInput, id?: string, startDraft = false) {
  const identity = captureApiRequestIdentity();
  const current = () =>
    identity.workspaceId === input.workspace_id && apiRequestIdentityIsCurrent(identity);
  if (!current()) throw new Error("Your Workspace changed.");
  const client = api();
  async function receive(result: { data?: ScratchpadItem; error?: unknown; response: Response }) {
    await settleApiUnauthorized(identity, result.response);
    if (!current()) throw new Error("Your Workspace changed.");
    if (!result.data || result.error)
      throw new Error(
        await errorMessage(result.response, "Could not save your changes", result.error),
      );
    if (result.data.workspace_id !== input.workspace_id || (id && result.data.id !== id))
      throw new Error("This item does not match your Workspace or note.");
    return result.data;
  }
  if (!id) return receive(await client.POST("/scratchpad", { body: input }));
  const params = { path: { id } };
  if (startDraft && input.expected_revision)
    return receive(
      await client.POST("/scratchpad/{id}/draft", {
        params,
        body: {
          workspace_id: input.workspace_id,
          expected_revision: input.expected_revision,
        },
      }),
    );
  return receive(await client.PUT("/scratchpad/{id}", { params, body: input }));
}
