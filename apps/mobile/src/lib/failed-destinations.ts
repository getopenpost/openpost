import type { components } from "@openpost/api-contract";
import { platformKey } from "./format";

type Rendition = components["schemas"]["RenditionResponse"];
type FailedDestination = Pick<Rendition, "status"> &
  Partial<Pick<Rendition, "delivery" | "error_action">>;
type NetworkDestination = Pick<Rendition, "platform"> &
  Partial<Pick<Rendition, "account" | "external_url" | "remote_unavailable_at">>;

/** The server sends a destination again only after a refusal it can prove. */
export function canRetryFailed(publication: {
  renditions?: readonly FailedDestination[] | null;
}): boolean {
  return (publication.renditions ?? []).some(
    (rendition) => rendition.status === "failed" && rendition.delivery?.recovery_action === "retry",
  );
}

/** The post may be live, or the fix is made on the network, so that is where to look. */
export function opensNetwork({ status, delivery, error_action }: FailedDestination): boolean {
  if (status === "failed" && error_action === "open_provider") return true;
  // Ordinary processing has no error. With one, the network's answer was unclear.
  if (delivery?.state === "processing" && delivery.error_kind) return true;
  return ["ambiguous", "manual_resolution", "awaiting_user"].includes(delivery?.state ?? "");
}

// Same addresses as `networkUrl` in `apps/web/src/lib/publications/network-url.ts`.
const PROFILES = new Map<string, (name: string) => string>([
  ["instagram", (name) => `https://www.instagram.com/${name}/`],
  ["x", (name) => `https://x.com/${name}`],
  ["threads", (name) => `https://www.threads.com/@${name}`],
  ["tiktok", (name) => `https://www.tiktok.com/@${name}`],
  ["bluesky", (name) => `https://bsky.app/profile/${name}`],
  ["pinterest", (name) => `https://www.pinterest.com/${name}/`],
]);

const HOMES = new Map([
  ["instagram", "https://www.instagram.com/"],
  ["x", "https://x.com/"],
  ["threads", "https://www.threads.com/"],
  ["tiktok", "https://www.tiktok.com/"],
  ["bluesky", "https://bsky.app/"],
  ["pinterest", "https://www.pinterest.com/"],
  ["linkedin", "https://www.linkedin.com/"],
  ["facebook", "https://www.facebook.com/"],
  ["youtube", "https://studio.youtube.com/"],
  ["googlebusiness", "https://business.google.com/"],
  ["discord", "https://discord.com/channels/@me"],
]);

/** The post, else the account, else the network. Empty when its address is not known. */
export function networkUrl(destination: NetworkDestination): string {
  const post = destination.remote_unavailable_at ? "" : (destination.external_url ?? "");
  if (post.startsWith("https://")) return post;
  const name = destination.account?.username?.replace(/^@/, "") ?? "";
  const [, local, host] = /^([\w.-]+)@([\w-]+(?:\.[\w-]+)+)$/.exec(name) ?? [];
  if (host) return `https://${host}/@${local}`;
  const key = platformKey(destination.platform);
  const profile = /^[\w.-]+$/.test(name) && PROFILES.get(key)?.(name);
  return profile || (HOMES.get(key) ?? "");
}
