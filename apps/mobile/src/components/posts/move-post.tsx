import { todayQueryKeys } from "@openpost/query-catalog";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { BottomDrawer } from "@/components/bottom-drawer";
import { QueryNotice } from "@/components/query-state";
import { Button } from "@/components/ui";
import { api, errorMessage } from "@/lib/api/client";
import { getWorkspaceId } from "@/lib/api/token-store";
import { isPast, nextHour, SchedulePicker } from "@/lib/composer/schedule-picker";
import { formatDateTime } from "@/lib/format";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { currentWorkspaceId } from "@/lib/queries";
import { invalidatePublicationData, type Publication } from "@/lib/query-cache";
import {
  captureWorkspaceQueryScope,
  queryActorScopeIsCurrent,
  requireCurrentQueryActor,
  requireCurrentQuerySession,
  workspaceQueryScopeIsCurrent,
  type WorkspaceQueryScope,
} from "@/lib/query-session";

/** Gives a scheduled post another time. Saving the time moves what is queued along with it. */
export function MovePost({
  onClose,
  publication,
}: {
  onClose: () => void;
  publication: Publication;
}) {
  const queryClient = useQueryClient();
  const [when, setWhen] = useState(() =>
    publication.scheduled_at ? new Date(publication.scheduled_at) : nextHour(),
  );
  const move = useMutation({
    mutationFn: async ({ scope, at }: { scope: WorkspaceQueryScope; at: Date }) => {
      requireCurrentQuerySession(scope);
      const { error, response } = await api().PUT("/publications/{id}", {
        params: { path: { id: publication.id } },
        body: { expected_revision: publication.revision, scheduled_at: at.toISOString() },
      });
      if (error) throw new Error(errorMessage(response, "Could not move the post", error));
      requireCurrentQueryActor(scope);
    },
    onSuccess: (_, { scope }) => {
      if (!workspaceQueryScopeIsCurrent(scope, getWorkspaceId())) return;
      void successHaptic();
      onClose();
    },
    onError: (_, { scope }) => {
      if (workspaceQueryScopeIsCurrent(scope, getWorkspaceId())) void errorHaptic();
    },
    onSettled: (_data, _error, { scope }) => {
      if (!queryActorScopeIsCurrent(scope)) return;
      void invalidatePublicationData(queryClient, {
        workspaceId: scope.workspaceId,
        publicationId: publication.id,
        activities: ["scheduled"],
        calendar: true,
      });
      void queryClient.invalidateQueries({ queryKey: todayQueryKeys.today(scope.workspaceId) });
    },
  });
  const unchanged = when.getTime() === Date.parse(publication.scheduled_at ?? "");
  return (
    <BottomDrawer compact open title="Move" dismissible={!move.isPending} onDismiss={onClose}>
      <SchedulePicker value={when} onChange={setWhen} />
      {move.error ? <QueryNotice message={move.error.message} /> : null}
      <Button
        title={
          isPast(when) ? "Choose a later time" : `Move to ${formatDateTime(when.toISOString())}`
        }
        intent="focal"
        loading={move.isPending}
        disabled={isPast(when) || unchanged}
        onPress={() =>
          move.mutate({ scope: captureWorkspaceQueryScope(currentWorkspaceId()), at: when })
        }
      />
    </BottomDrawer>
  );
}
