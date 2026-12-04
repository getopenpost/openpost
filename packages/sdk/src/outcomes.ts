import type { OpenPostRetryDisposition } from "./errors.js";
import type { Post, PostVariant } from "./types.js";

/**
 * Per-account outcome. `unknown` means the SDK cannot prove the provider result (published without a native id, or failed without error detail); reconcile before retrying.
 */
export type VariantOutcomeState =
  | "draft"
  | "ready"
  | "scheduled"
  | "publishing"
  | "published"
  | "failed"
  | "unknown";

/** Outcome of one post variant, with retry guidance. */
export interface VariantOutcome {
  state: VariantOutcomeState;
  variantId: string;
  socialAccountId: string;
  platform: string;
  externalId?: string;
  externalUrl?: string;
  errorMessage?: string;
  retryable: boolean;
  disposition: OpenPostRetryDisposition;
}

function failedDisposition(rendition: PostVariant): {
  retryable: boolean;
  disposition: OpenPostRetryDisposition;
} {
  if (rendition.error_http_status === 401) {
    return { retryable: false, disposition: "after-reconnect" };
  }
  if (rendition.error_retryable) {
    return { retryable: true, disposition: "after-delay" };
  }
  return { retryable: false, disposition: "never" };
}

/**
 * Maps one {@link PostVariant} to a {@link VariantOutcome}.
 */
export function describeVariant(rendition: PostVariant): VariantOutcome {
  const base = {
    variantId: rendition.id,
    socialAccountId: rendition.social_account_id,
    platform: rendition.platform,
  };
  switch (rendition.status) {
    case "draft":
      return {
        ...base,
        state: "draft",
        retryable: false,
        disposition: "never",
      };
    case "ready":
      return {
        ...base,
        state: "ready",
        retryable: false,
        disposition: "never",
      };
    case "scheduled":
      return {
        ...base,
        state: "scheduled",
        retryable: false,
        disposition: "never",
      };
    case "publishing":
      return {
        ...base,
        state: "publishing",
        retryable: false,
        disposition: "never",
      };
    case "published": {
      if (rendition.external_id) {
        return {
          ...base,
          state: "published",
          externalId: rendition.external_id,
          ...(rendition.external_url !== undefined ? { externalUrl: rendition.external_url } : {}),
          retryable: false,
          disposition: "never",
        };
      }
      return {
        ...base,
        state: "unknown",
        retryable: false,
        disposition: "reconcile-first",
      };
    }
    case "failed": {
      if (!rendition.error_message && !rendition.error_code && !rendition.error_kind) {
        return {
          ...base,
          state: "unknown",
          retryable: false,
          disposition: "reconcile-first",
        };
      }
      return {
        ...base,
        state: "failed",
        ...(rendition.error_message !== undefined ? { errorMessage: rendition.error_message } : {}),
        ...failedDisposition(rendition),
      };
    }
    default: {
      const unreachable: never = rendition.status as never;
      throw new Error(`Unknown rendition status: ${String(unreachable)}`);
    }
  }
}

/**
 * Aggregate result: `complete` when every variant is published, `partial` when some are published, failed, or unknown, else `pending`.
 */
export type PostOutcomeStatus = "pending" | "complete" | "partial";

/** Counts and per-account outcomes for a post. */
export interface PostOutcomeSummary {
  status: PostOutcomeStatus;
  total: number;
  published: number;
  failed: number;
  pending: number;
  unknown: number;
  outcomes: VariantOutcome[];
}

/**
 * Summarizes a post's per-account results. A finished job does not mean every network published, so call this after `posts.wait`.
 * @example
 * const summary = summarizePost(await openpost.posts.get(id));
 * console.log(summary.status, summary.failed, summary.unknown);
 * @see {@link https://openpo.st/docs/automate/sdk/reliability#read-the-outcome-per-account}
 */
export function summarizePost(publication: Post): PostOutcomeSummary {
  const outcomes = publication.renditions.map(describeVariant);
  let published = 0;
  let failed = 0;
  let unknown = 0;
  for (const outcome of outcomes) {
    if (outcome.state === "published") published += 1;
    else if (outcome.state === "failed") failed += 1;
    else if (outcome.state === "unknown") unknown += 1;
  }
  const pending = outcomes.length - published - failed - unknown;
  const status: PostOutcomeStatus =
    outcomes.length > 0 && published === outcomes.length
      ? "complete"
      : published > 0 || failed > 0 || unknown > 0
        ? "partial"
        : "pending";
  return {
    status,
    total: outcomes.length,
    published,
    failed,
    pending,
    unknown,
    outcomes,
  };
}
