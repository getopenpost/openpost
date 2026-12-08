import { getWorkspaceId } from "@/lib/api/token-store";
import { currentWorkspaceId } from "@/lib/queries";
import type { PublicationActivity } from "@/lib/query-policy";
import {
  captureWorkspaceQueryScope,
  workspaceQueryScopeIsCurrent,
  type WorkspaceQueryScope,
} from "@/lib/query-session";

export type EditorMutationScope = WorkspaceQueryScope & {
  publicationId: string;
  originalActivity: PublicationActivity;
  originalCalendarEntry: boolean;
};

export function captureEditorMutationScope(
  publicationId: string,
  originalActivity: PublicationActivity,
  originalCalendarEntry: boolean,
): EditorMutationScope {
  return {
    ...captureWorkspaceQueryScope(currentWorkspaceId()),
    publicationId,
    originalActivity,
    originalCalendarEntry,
  };
}

export function workspaceScopeIsCurrent(scope: WorkspaceQueryScope): boolean {
  return workspaceQueryScopeIsCurrent(scope, getWorkspaceId());
}

export function publicationActivity(status: string): PublicationActivity {
  if (status === "scheduled" || status === "publishing") return "scheduled";
  if (status === "published") return "published";
  if (status === "failed") return "failed";
  return "draft";
}
