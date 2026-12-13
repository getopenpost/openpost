import { openPostWorkspaceKey } from "./keys";
import type { QueryCachePlan } from "./cache-plan";
import { openPostQueryPolicy, queryStaleTime } from "./policies";

export type TrackedLinkStatus = "active" | "paused" | "archived";
export type LinkDomainStatus = "active" | "pending" | "disabled";
export type TrackedLinkReportDays = 7 | 30 | 90 | 365;

export interface TrackedLinkTarget {
  url: string;
  weight: number;
}

export interface TrackedLinkInput {
  destination: string;
  domain?: string;
  slug?: string;
  title?: string;
  campaign?: string;
  tags?: string[];
  expires_at?: string;
  next_destination?: string;
  switch_at?: string;
  targets?: TrackedLinkTarget[];
}

export interface TrackedLinkUpdate extends TrackedLinkInput {
  revision: number;
  status: TrackedLinkStatus;
}

export interface TrackedLink {
  id: string;
  domain: string;
  slug: string;
  destination: string;
  short_url: string;
  title: string;
  campaign: string;
  status: TrackedLinkStatus;
  created_at: string;
  tags: string[];
  revision: number;
  /** Stored clicks over the last 30 days. */
  clicks: number;
  /** A published or approved destination that can no longer change. */
  locked: boolean;
  expires_at?: string;
  next_destination?: string;
  switch_at?: string;
  targets?: TrackedLinkTarget[];
}

export interface LinkDomain {
  id: string;
  hostname: string;
  status: LinkDomainStatus;
  /** TXT value for `_openpost.<hostname>`. Present for administrators only. */
  challenge?: string;
  shared: boolean;
}

export interface TrackedLinkLibrary {
  links: TrackedLink[];
  domains: LinkDomain[];
  default_domain: string;
  /** Active and pending branded domains per workspace. 0 means unlimited. */
  domain_limit: number;
  can_administer: boolean;
  total: number;
  used: number;
  limit: number;
  cname: string;
}

export interface TrackedLinkBreakdown {
  dimension: string;
  label: string;
  clicks: number;
}

export interface TrackedLinkPlacement {
  link_id: string;
  publication_id: string;
  account_id: string;
  platform: string;
  title: string;
  published_at: string;
  /** Clicks cover every placement, so they cannot be credited to this post. */
  shared: boolean;
  clicks: number;
}

export interface TrackedLinkNetworkResult {
  account_id: string;
  platform: string;
  impressions?: number;
  likes?: number;
  clicks?: number;
}

export interface TrackedLinkReport {
  versions?: {
    revision: number;
    changed_at: string;
    destination: string;
    next_destination?: string;
    switch_at?: string;
    targets?: TrackedLinkTarget[] | null;
    status: string;
    expires_at?: string;
  }[];
  clicks: number;
  partial: boolean;
  days: number;
  updated_at: string;
  daily: { day: string; clicks: number }[];
  breakdowns: TrackedLinkBreakdown[];
  links: TrackedLink[];
  placements: TrackedLinkPlacement[];
  network: TrackedLinkNetworkResult[];
}

export interface TrackedLinkLibraryFilter {
  q?: string;
  limit?: number;
  offset?: number;
}

export interface TrackedLinkReportFilter {
  link_id?: string;
  publication_id?: string;
  days?: number;
}

export interface TrackedLinkQueryAPI {
  getLinkLibrary(
    workspaceId: string,
    filter: TrackedLinkLibraryFilter,
    signal: AbortSignal,
  ): Promise<TrackedLinkLibrary>;
  getLinkReport(
    workspaceId: string,
    filter: TrackedLinkReportFilter,
    signal: AbortSignal,
  ): Promise<TrackedLinkReport>;
}

const root = (workspaceId: string) => openPostWorkspaceKey(workspaceId, "tracked-links");

export const trackedLinkQueryKeys = {
  all: root,
  qr: (workspaceId: string, id: string, format: "png" | "svg") =>
    [...root(workspaceId), "qr", id, format] as const,
  library: (workspaceId: string, filter: TrackedLinkLibraryFilter = {}) =>
    [
      ...root(workspaceId),
      "library",
      { limit: filter.limit ?? 50, offset: filter.offset ?? 0, q: filter.q?.trim() ?? "" },
    ] as const,
  report: (workspaceId: string, filter: TrackedLinkReportFilter = {}) =>
    [
      ...root(workspaceId),
      "report",
      {
        days: filter.days ?? 30,
        link: filter.link_id ?? "",
        publication: filter.publication_id ?? "",
      },
    ] as const,
};

export function trackedLinkQRQueryOptions(
  getQR: (
    workspaceId: string,
    id: string,
    format: "png" | "svg",
    signal: AbortSignal,
  ) => Promise<string>,
  workspaceId: string,
  id: string,
  format: "png" | "svg",
) {
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey: trackedLinkQueryKeys.qr(workspaceId, id, format),
    enabled: Boolean(workspaceId && id),
    queryFn: ({ signal }: { signal: AbortSignal }) => getQR(workspaceId, id, format, signal),
  };
}

export function trackedLinkLibraryQueryOptions(
  api: Pick<TrackedLinkQueryAPI, "getLinkLibrary">,
  workspaceId: string,
  filter: TrackedLinkLibraryFilter = {},
) {
  const normalized = {
    limit: filter.limit ?? 50,
    offset: filter.offset ?? 0,
    q: filter.q?.trim() ?? "",
  };
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey: trackedLinkQueryKeys.library(workspaceId, normalized),
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.getLinkLibrary(workspaceId, normalized, signal),
  };
}

export function trackedLinkReportQueryOptions(
  api: Pick<TrackedLinkQueryAPI, "getLinkReport">,
  workspaceId: string,
  filter: TrackedLinkReportFilter = {},
) {
  const normalized = { ...filter, days: filter.days ?? 30 };
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey: trackedLinkQueryKeys.report(workspaceId, normalized),
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      api.getLinkReport(workspaceId, normalized, signal),
  };
}

/** Link and domain writes change the library, its allowance and every report that names a link. */
export function trackedLinkMutationCachePlan(workspaceId: string): QueryCachePlan {
  return { invalidate: [{ queryKey: trackedLinkQueryKeys.all(workspaceId) }] };
}
