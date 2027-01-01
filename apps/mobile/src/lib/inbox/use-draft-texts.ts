import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";
import { inboxStorageScope, readDraftTexts } from "./storage";

const NONE: ReadonlyMap<string, string> = new Map();

/** Replies someone started in these chats and has not sent, read again when the list shows. */
export function useDraftTexts(workspaceId: string, conversationIds: readonly string[]) {
  const [drafts, setDrafts] = useState(NONE);
  useFocusEffect(
    useCallback(() => {
      let current = true;
      if (conversationIds.length)
        void readDraftTexts(inboxStorageScope(workspaceId), conversationIds)
          .then((texts) => current && setDrafts(texts.size ? texts : NONE))
          // A chat still opens with its own draft; only the hint in the list is missing.
          .catch(() => undefined);
      return () => {
        current = false;
      };
    }, [workspaceId, conversationIds]),
  );
  return drafts;
}
