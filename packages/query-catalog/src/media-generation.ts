import type { components } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, queryStaleTime, stableQueryStaleTime } from "./policies";

export type MediaGenerationConnection = components["schemas"]["GenerationConnection"];
export type MediaGenerationModel = components["schemas"]["GenerationModel"];
export type MediaGenerationMode = components["schemas"]["GenerationMode"];
export type MediaGenerationInput = components["schemas"]["GenerationInput"];
export type MediaGenerationOption = components["schemas"]["GenerationOption"];
export type MediaGenerationRun = components["schemas"]["MediaGenerationRun"];

export const mediaGenerationKeys = {
  connection: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "media-generation"),
  models: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "media-generation-models"),
  runs: (workspaceId: string, actorId: string) =>
    openPostWorkspaceKey(workspaceId, "media-generations", actorId),
};

export function mediaGenerationConnectionOptions(
  read: (signal: AbortSignal) => Promise<MediaGenerationConnection>,
  workspaceId: string,
) {
  return {
    ...openPostQueryPolicy(stableQueryStaleTime),
    queryKey: mediaGenerationKeys.connection(workspaceId),
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext) => read(signal),
  };
}

export function mediaGenerationModelsOptions(
  read: (signal: AbortSignal) => Promise<MediaGenerationModel[]>,
  workspaceId: string,
) {
  return {
    ...openPostQueryPolicy(stableQueryStaleTime),
    queryKey: mediaGenerationKeys.models(workspaceId),
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext) => read(signal),
  };
}

export function mediaGenerationRunsOptions(
  read: (signal: AbortSignal) => Promise<MediaGenerationRun[]>,
  workspaceId: string,
  actorId: string,
) {
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey: mediaGenerationKeys.runs(workspaceId, actorId),
    enabled: Boolean(workspaceId && actorId),
    queryFn: ({ signal }: QueryFunctionContext) => read(signal),
  };
}
