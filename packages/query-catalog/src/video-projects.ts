import type { components } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, queryStaleTime } from "./policies";

export type VideoProjectSummary = components["schemas"]["VideoProjectSummaryResponse"];
export type VideoProject = components["schemas"]["VideoProjectResponse"];
export type VideoProjectRevision = components["schemas"]["VideoProjectRevisionResponse"];
export type VideoProjectConflict = components["schemas"]["VideoProjectConflictResponse"];
export type VideoProjectAsset = components["schemas"]["ProjectAssetResponse"];

export interface VideoHistoryPage<T> {
  items: T[];
  nextCursor: string;
}

// Project pickers search the whole workspace locally, including older projects.
export async function collectVideoProjectSummaries(
  read: (cursor?: string) => Promise<{ data: VideoProjectSummary[]; response: Response }>,
): Promise<VideoProjectSummary[]> {
  const projects = new Map<string, VideoProjectSummary>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const { data, response } = await read(cursor);
    for (const project of data) projects.set(project.id, project);
    cursor = response.headers.get("X-Next-Cursor") || undefined;
    if (cursor && seen.has(cursor)) throw new Error("Repeated video project cursor");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return [...projects.values()];
}

export interface VideoProjectQueryAPI {
  listVideoProjectSummaries(
    workspaceId: string,
    includeTrash: boolean,
    signal: AbortSignal,
  ): Promise<VideoProjectSummary[]>;
  getVideoProject(
    workspaceId: string,
    projectId: string,
    signal: AbortSignal,
  ): Promise<VideoProject>;
  listVideoProjectRevisions(
    workspaceId: string,
    projectId: string,
    signal: AbortSignal,
    cursor: string,
  ): Promise<VideoHistoryPage<VideoProjectRevision>>;
  listVideoProjectConflicts(
    workspaceId: string,
    projectId: string,
    signal: AbortSignal,
    cursor: string,
  ): Promise<VideoHistoryPage<VideoProjectConflict>>;
  listVideoProjectAssets(
    workspaceId: string,
    projectId: string,
    signal: AbortSignal,
  ): Promise<VideoProjectAsset[]>;
}

export const videoProjectQueryKeys = {
  all: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "video-projects"),
  lists: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "video-projects", "list"),
  list: (workspaceId: string, includeTrash: boolean) =>
    openPostWorkspaceKey(workspaceId, "video-projects", "list", { includeTrash }),
  summaries: (workspaceId: string, includeTrash: boolean) =>
    openPostWorkspaceKey(workspaceId, "video-projects", "list", "summaries", { includeTrash }),
  detail: (workspaceId: string, projectId: string) =>
    openPostWorkspaceKey(workspaceId, "video-projects", "detail", projectId),
  revisions: (workspaceId: string, projectId: string) =>
    openPostWorkspaceKey(workspaceId, "video-projects", "detail", projectId, "revisions"),
  conflicts: (workspaceId: string, projectId: string) =>
    openPostWorkspaceKey(workspaceId, "video-projects", "detail", projectId, "conflicts"),
  assets: (workspaceId: string, projectId: string) =>
    openPostWorkspaceKey(workspaceId, "video-projects", "detail", projectId, "assets"),
};

export function videoProjectSummariesQueryOptions(
  api: Pick<VideoProjectQueryAPI, "listVideoProjectSummaries">,
  workspaceId: string,
  includeTrash = false,
) {
  const queryKey = videoProjectQueryKeys.summaries(workspaceId, includeTrash);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listVideoProjectSummaries(workspaceId, includeTrash, signal),
  };
}

export function videoProjectDetailQueryOptions(
  api: Pick<VideoProjectQueryAPI, "getVideoProject">,
  workspaceId: string,
  projectId: string,
) {
  const queryKey = videoProjectQueryKeys.detail(workspaceId, projectId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && projectId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getVideoProject(workspaceId, projectId, signal),
  };
}

export function videoProjectRevisionsQueryOptions(
  api: Pick<VideoProjectQueryAPI, "listVideoProjectRevisions">,
  workspaceId: string,
  projectId: string,
  cursor = "",
) {
  const queryKey = [...videoProjectQueryKeys.revisions(workspaceId, projectId), cursor] as const;
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && projectId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listVideoProjectRevisions(workspaceId, projectId, signal, cursor),
  };
}

export function videoProjectConflictsQueryOptions(
  api: Pick<VideoProjectQueryAPI, "listVideoProjectConflicts">,
  workspaceId: string,
  projectId: string,
  cursor = "",
) {
  const queryKey = [...videoProjectQueryKeys.conflicts(workspaceId, projectId), cursor] as const;
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && projectId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listVideoProjectConflicts(workspaceId, projectId, signal, cursor),
  };
}

export function videoProjectAssetsQueryOptions(
  api: Pick<VideoProjectQueryAPI, "listVideoProjectAssets">,
  workspaceId: string,
  projectId: string,
) {
  const queryKey = videoProjectQueryKeys.assets(workspaceId, projectId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && projectId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.listVideoProjectAssets(workspaceId, projectId, signal),
  };
}
