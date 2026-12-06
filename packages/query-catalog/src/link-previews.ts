import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostQueryPolicy, stableQueryStaleTime } from "./policies";

export interface LinkPreviewMetadata {
  url: string;
  title?: string;
  description?: string;
  image_url?: string;
  site_name?: string;
}

export interface LinkPreviewQueryAPI {
  getLinkPreview(url: string, signal: AbortSignal): Promise<LinkPreviewMetadata>;
}

/** Open Graph metadata for a linked page, shared by every preview that links it. */
export function linkPreviewQueryOptions(api: LinkPreviewQueryAPI, url: string) {
  const normalized = url.trim();
  const queryKey = ["openpost", "v1", "link-previews", normalized] as const;
  return {
    ...openPostQueryPolicy(stableQueryStaleTime),
    queryKey,
    enabled: /^https?:\/\/[^/\s]+/iu.test(normalized),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.getLinkPreview(normalized, signal),
  };
}
