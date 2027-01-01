import { useQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import {
  engagementDetailQueryOptions,
  inboxQueryKeys,
  type ConversationPage,
  type EngagementPage,
} from "@openpost/query-catalog";
import { mobileInboxAPI, type Comment, type Conversation } from "./api";
import { useWorkspaceId } from "../queries";

/** The list row someone tapped, shown while the full answer loads. */
function listedItem<T extends { id: string }>(
  lists: readonly [unknown, InfiniteData<{ items: T[] | null }> | undefined][],
  id: string,
): T | undefined {
  for (const [, list] of lists)
    for (const page of Array.isArray(list?.pages) ? list.pages : []) {
      const found = page.items?.find((item) => item.id === id);
      if (found) return found;
    }
}

export function useListedConversation(workspaceId: string, id: string): Conversation | undefined {
  return listedItem(
    useQueryClient().getQueriesData<InfiniteData<ConversationPage>>({
      queryKey: inboxQueryKeys.conversationsRoot(workspaceId),
    }),
    id,
  );
}

export function useComment(id: string) {
  const workspaceId = useWorkspaceId() ?? "";
  const queryClient = useQueryClient();
  return useQuery({
    ...engagementDetailQueryOptions(mobileInboxAPI, workspaceId, id),
    placeholderData: () => {
      const item = listedItem<Comment>(
        queryClient.getQueriesData<InfiniteData<EngagementPage>>({
          queryKey: inboxQueryKeys.engagementRoot(workspaceId),
        }),
        id,
      );
      return item ? { item, parents: null, replies: null } : undefined;
    },
  });
}
