import { canRetryFailed, networkUrl, opensNetwork } from "@/lib/failed-destinations";
import { platformLabel } from "@/lib/format";
import type { Publication } from "@/lib/query-cache";
import { refusedPartMessages } from "@/lib/refused-parts";

type Rendition = NonNullable<Publication["renditions"]>[number];

export type GoingOutRow = {
  id: string;
  accountId: string;
  platform: string;
  name: string;
  /** Set only when two accounts on one network need telling apart. */
  account?: string;
  state: "live" | "sending" | "waiting" | "trouble";
  reason?: string;
  fix?: { kind: "reconnect" } | { kind: "open"; url: string };
};

export type GoingOut = {
  rows: GoingOutRow[];
  live: number;
  /** Nothing here will change without somebody acting. */
  settled: boolean;
  canRetry: boolean;
  headline: string;
};

function rowState(rendition: Rendition): GoingOutRow["state"] {
  if (rendition.status === "published") return "live";
  if (rendition.status === "failed") return "trouble";
  if (rendition.status !== "publishing") return "waiting";
  // The network's answer was unclear, so it may be live already. The server keeps looking.
  return opensNetwork(rendition) ? "trouble" : "sending";
}

function row(rendition: Rendition, shared: ReadonlySet<string>): GoingOutRow {
  const state = rowState(rendition);
  const name = platformLabel(rendition.platform);
  const result: GoingOutRow = {
    id: rendition.id,
    accountId: rendition.social_account_id,
    platform: rendition.platform,
    name,
    state,
    ...(shared.has(name) && rendition.account?.username
      ? { account: rendition.account.username }
      : {}),
  };
  if (state === "live") {
    const missing = refusedPartMessages(rendition).join(" ");
    return missing ? { ...result, reason: missing } : result;
  }
  if (state !== "trouble")
    return rendition.error_message ? { ...result, reason: rendition.error_message } : result;
  const url = opensNetwork(rendition) ? networkUrl(rendition) : "";
  return {
    ...result,
    reason:
      rendition.error_message ||
      (rendition.status === "failed" ? "It was not sent" : `Check ${name} to see if it is live`),
    ...(rendition.error_action === "reconnect"
      ? { fix: { kind: "reconnect" as const } }
      : url
        ? { fix: { kind: "open" as const, url } }
        : {}),
  };
}

/** What the going out screen says, read only from what the server has stored. */
export function goingOut(publication: Pick<Publication, "status" | "renditions">): GoingOut {
  const renditions = publication.renditions ?? [];
  const names = renditions.map((item) => platformLabel(item.platform));
  const shared = new Set(names.filter((name, index) => names.indexOf(name) !== index));
  const rows = renditions.map((item) => row(item, shared));
  const live = rows.filter((item) => item.state === "live").length;
  const settled =
    rows.length > 0 &&
    renditions.every(
      (item) =>
        item.status === "published" ||
        // A planned retry is still on its way.
        (item.status === "failed" && !(item.error_retryable && item.error_retry_at)),
    ) &&
    publication.status !== "publishing";
  return {
    rows,
    live,
    settled,
    canRetry: settled && canRetryFailed(publication),
    headline:
      settled && !live
        ? "Nothing went out"
        : live === 1 && rows.length === 1
          ? "network is live"
          : "networks are live",
  };
}
