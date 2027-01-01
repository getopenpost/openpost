import {
  api,
  apiRequestIdentityIsCurrent,
  captureApiRequestIdentity,
  errorMessage,
  settleApiUnauthorized,
} from "@/lib/api/client";

async function change(
  request: () => Promise<{ error?: unknown; response: Response }>,
  fallback: string,
): Promise<void> {
  const identity = captureApiRequestIdentity();
  const { error, response } = await request();
  await settleApiUnauthorized(identity, response);
  if (!apiRequestIdentityIsCurrent(identity)) throw new Error("Your Workspace changed.");
  if (error) throw new Error(errorMessage(response, fallback, error));
}

export function describeMedia(id: string, alt_text: string): Promise<void> {
  return change(
    () => api().PATCH("/media/{id}", { params: { path: { id } }, body: { alt_text } }),
    "Could not save the description",
  );
}

/** The server keeps it in Trash for a while, and refuses while a post still needs it. */
export function trashMedia(id: string): Promise<void> {
  return change(
    () => api().DELETE("/media/{id}", { params: { path: { id } } }),
    "Could not delete this file",
  );
}
