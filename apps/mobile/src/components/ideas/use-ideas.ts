import { scratchpadKey, type ScratchpadItem } from "@openpost/query-catalog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";

import { deleteIdea } from "@/components/ideas/delete-idea";
import { ideaChanged, newestFirst, postWords } from "@/components/ideas/idea-words";
import { getWorkspaceId } from "@/lib/api/token-store";
import { scratchpadOptions } from "@/lib/query-api";
import { invalidatePublicationData } from "@/lib/query-cache";
import {
  captureWorkspaceQueryScope,
  queryActorScopeIsCurrent,
  workspaceQueryScopeIsCurrent,
} from "@/lib/query-session";
import { scratchpadInput, type ScratchpadInput } from "@/lib/scratchpad";
import { startScratchpadDraft, writeScratchpad } from "@/lib/scratchpad-api";

type Edit = (update: (items: ScratchpadItem[]) => ScratchpadItem[]) => Promise<void>;

/** The workspace's ideas and every change to them. One change runs at a time. */
export function useIdeas(workspaceId: string) {
  const queryClient = useQueryClient();
  const query = useQuery(scratchpadOptions(workspaceId));
  const items = useMemo(() => newestFirst(query.data ?? []), [query.data]);
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const key = scratchpadKey(workspaceId);

  async function change(action: (edit: Edit) => Promise<void>): Promise<string> {
    if (running.current) return "";
    running.current = true;
    setBusy(true);
    const scope = captureWorkspaceQueryScope(workspaceId);
    const current = () => workspaceQueryScopeIsCurrent(scope, getWorkspaceId());
    const edit: Edit = async (update) => {
      if (!current()) throw new Error("Your Workspace changed.");
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<ScratchpadItem[]>(key, (existing) => existing && update(existing));
    };
    try {
      await action(edit);
      return "";
    } catch (cause) {
      if (!current()) return "";
      return cause instanceof Error ? cause.message : "Could not save your changes.";
    } finally {
      if (queryActorScopeIsCurrent(scope)) void queryClient.invalidateQueries({ queryKey: key });
      running.current = false;
      setBusy(false);
    }
  }

  const put = (item: ScratchpadItem) => (existing: ScratchpadItem[]) => [
    item,
    ...existing.filter(({ id }) => id !== item.id),
  ];

  return {
    busy,
    items,
    query,
    /** Each change resolves to what went wrong, or to nothing. */
    save: (input: ScratchpadInput, id?: string) =>
      change(async (edit) => edit(put(await writeScratchpad(input, id)))),
    remove: (item: ScratchpadItem) =>
      change(async (edit) => {
        await deleteIdea(item);
        await edit((existing) => existing.filter(({ id }) => id !== item.id));
      }),
    /**
     * Saves the idea and starts its post. `onSaved` hands back the saved idea before the post is
     * made, so trying again after a failure never saves it twice.
     */
    write: (
      input: ScratchpadInput,
      item: ScratchpadItem | undefined,
      {
        onPost,
        onSaved,
      }: { onPost: (id: string) => void; onSaved?: (item: ScratchpadItem) => void },
    ) =>
      change(async (edit) => {
        const body = { ...input, draft_text: postWords(input) };
        let saved = item;
        if (!saved || ideaChanged(body, scratchpadInput(workspaceId, saved))) {
          saved = await writeScratchpad(body, item?.id);
          await edit(put(saved));
          onSaved?.(saved);
        }
        const result = await startScratchpadDraft(saved);
        await edit(put(result));
        void invalidatePublicationData(queryClient, { workspaceId, activities: ["draft"] });
        if (result.publication_id) onPost(result.publication_id);
      }),
  };
}
