import type { ScratchpadItem } from "@openpost/query-catalog";
import {
  api,
  apiRequestIdentityIsCurrent,
  captureApiRequestIdentity,
  errorMessage,
  settleApiUnauthorized,
} from "./api/client";
import type { ScratchpadInput } from "./scratchpad";

function scratchpadRequest(workspaceId: string, id?: string) {
  const identity = captureApiRequestIdentity();
  const requireCurrent = () => {
    if (identity.workspaceId !== workspaceId || !apiRequestIdentityIsCurrent(identity))
      throw new Error("Your Workspace changed.");
  };
  requireCurrent();
  return async (result: { data?: ScratchpadItem; error?: unknown; response: Response }) => {
    await settleApiUnauthorized(identity, result.response);
    requireCurrent();
    if (!result.data || result.error)
      throw new Error(errorMessage(result.response, "Could not save your changes", result.error));
    if (result.data.workspace_id !== workspaceId || (id && result.data.id !== id))
      throw new Error("This item does not match your Workspace or note.");
    return result.data;
  };
}

export async function writeScratchpad(input: ScratchpadInput, id?: string) {
  const receive = scratchpadRequest(input.workspace_id, id);
  if (!id) return receive(await api().POST("/scratchpad", { body: input }));
  return receive(await api().PUT("/scratchpad/{id}", { params: { path: { id } }, body: input }));
}

/** Turns the saved draft text of an idea into a post. */
export async function startScratchpadDraft(item: ScratchpadItem) {
  const receive = scratchpadRequest(item.workspace_id, item.id);
  return receive(
    await api().POST("/scratchpad/{id}/draft", {
      params: { path: { id: item.id } },
      body: { workspace_id: item.workspace_id, expected_revision: item.revision },
    }),
  );
}
