import type { ScratchpadItem } from "@openpost/query-catalog";
import {
  api,
  apiRequestIdentityIsCurrent,
  captureApiRequestIdentity,
  errorMessage,
  settleApiUnauthorized,
} from "@/lib/api/client";

/** Deletes one idea as it was last seen. Its post stays. */
export async function deleteIdea(item: ScratchpadItem): Promise<void> {
  const identity = captureApiRequestIdentity();
  const { error, response } = await api().DELETE("/scratchpad/{id}", {
    params: {
      path: { id: item.id },
      query: { workspace_id: item.workspace_id, expected_revision: item.revision },
    },
  });
  await settleApiUnauthorized(identity, response);
  if (!apiRequestIdentityIsCurrent(identity)) throw new Error("Your Workspace changed.");
  if (error) throw new Error(errorMessage(response, "Could not delete this idea", error));
}
