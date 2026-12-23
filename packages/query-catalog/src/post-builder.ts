import type { components } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostQueryKeys } from "./keys";
import { openPostQueryPolicy, stableQueryStaleTime } from "./policies";

export type PostBuilderStatus = components["schemas"]["PostBuilderStatusOutputBody"];

export interface PostBuilderQueryAPI {
  postBuilderStatus(signal: AbortSignal): Promise<PostBuilderStatus>;
}

/** Which writing help this server offers. It only changes when the server is set up again. */
export function postBuilderStatusQueryOptions(api: PostBuilderQueryAPI) {
  const queryKey = openPostQueryKeys.postBuilder();
  return {
    ...openPostQueryPolicy(stableQueryStaleTime),
    queryKey,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) => api.postBuilderStatus(signal),
  };
}
