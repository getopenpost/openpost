import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, errorMessage } from "@/lib/api/client";
import { cacheCreatedPublication, invalidatePublicationData } from "@/lib/query-cache";
import { queryKeys } from "@/lib/query-policy";
import {
  queryActorScopeIsCurrent,
  requireCurrentQuerySession,
  type WorkspaceQueryScope,
} from "@/lib/query-session";

type CreateDraftRequest = {
  scope: WorkspaceQueryScope;
  text: string;
  /** A file already in the media library. */
  mediaId?: string;
  scheduledAt?: Date;
};

/** Saves a new draft and puts it at the top of the lists before the next refresh. */
export function useCreateDraft() {
  const queryClient = useQueryClient();
  return useMutation({
    onMutate: ({ scope }: CreateDraftRequest) =>
      queryClient.cancelQueries({
        queryKey: queryKeys.publicationActivity(scope.workspaceId, "draft"),
        exact: true,
      }),
    mutationFn: async ({ scope, text, mediaId, scheduledAt }: CreateDraftRequest) => {
      requireCurrentQuerySession(scope);
      const { data, error, response } = await api().POST("/publications", {
        body: {
          workspace_id: scope.workspaceId,
          creation_preset: "post",
          content_profile: "short_text",
          title: "",
          source_text: text,
          scheduled_at: scheduledAt?.toISOString(),
          media: mediaId ? [{ media_id: mediaId }] : undefined,
        },
      });
      if (error || !data) throw new Error(errorMessage(response, "Could not save draft", error));
      return { publication: data, scope };
    },
    onSuccess: async ({ publication, scope }) => {
      if (!queryActorScopeIsCurrent(scope)) return;
      await queryClient.cancelQueries({
        queryKey: queryKeys.publicationActivity(scope.workspaceId, "draft"),
        exact: true,
      });
      if (!queryActorScopeIsCurrent(scope)) return;
      cacheCreatedPublication(queryClient, scope.workspaceId, publication);
      void invalidatePublicationData(queryClient, {
        workspaceId: scope.workspaceId,
        activities: ["draft"],
      });
    },
    onError: (_, { scope }) => {
      if (!queryActorScopeIsCurrent(scope)) return;
      void invalidatePublicationData(queryClient, {
        workspaceId: scope.workspaceId,
        activities: ["draft"],
      });
    },
  });
}
