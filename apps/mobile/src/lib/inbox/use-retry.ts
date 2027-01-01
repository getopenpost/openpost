import { useCallback } from "react";
import { retryMessage } from "./api";
import { getInboxOnline } from "./connection";
import type { PendingSend } from "./state";
import type { ThreadMessage } from "./thread";

/** Sends a failed message again under its first identity, so the network never gets it twice. */
export function useMessageRetry({
  conversationId,
  onError,
  reload,
  submit,
  workspaceId,
}: {
  conversationId: string;
  onError: (message: string) => void;
  reload: () => Promise<unknown>;
  submit: (send: PendingSend) => Promise<unknown>;
  workspaceId: string;
}) {
  return useCallback(
    async (message: ThreadMessage) => {
      if ("operationId" in message) {
        await submit(message);
        return;
      }
      if (!getInboxOnline()) return;
      try {
        await retryMessage(workspaceId, conversationId, message.id);
        await reload();
      } catch (cause) {
        onError(cause instanceof Error ? cause.message : "Could not retry this message");
      }
    },
    [conversationId, onError, reload, submit, workspaceId],
  );
}
