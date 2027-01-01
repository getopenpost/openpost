import { describe, expect, test } from "bun:test";
import type { components } from "@openpost/api-contract";
import { canRetryFailed, networkUrl, opensNetwork } from "./failed-destinations";

type Destination = Parameters<typeof opensNetwork>[0] & Parameters<typeof networkUrl>[0];
type Delivery = components["schemas"]["ProviderDeliveryResponse"];

const destination = (
  state: string,
  recovery: Delivery["recovery_action"],
  overrides: Partial<Destination> = {},
): Destination => ({
  platform: "instagram",
  status: "failed",
  account: { platform: "instagram", username: "tejoclay", display_name: "@tejoclay" },
  delivery: {
    state,
    recovery_action: recovery,
    target_key: "",
    current_attempt_id: "attempt",
    current_attempt_number: 1,
    current_attempt_created_at: "2026-12-23T10:00:00Z",
  },
  ...overrides,
});

describe("a failed post", () => {
  test("offers a retry only where the server allows one", () => {
    const unsure = destination("manual_resolution", "manual_resolution");
    const refused = destination("rejected", "retry");
    expect(canRetryFailed({ renditions: [unsure] })).toBe(false);
    expect(canRetryFailed({ renditions: [unsure, refused] })).toBe(true);
    expect(canRetryFailed({ renditions: [destination("rejected", "none")] })).toBe(false);
    expect(canRetryFailed({ renditions: null })).toBe(false);
  });

  test("opens the network where the post may be live or the fix is made there", () => {
    expect(opensNetwork(destination("manual_resolution", "manual_resolution"))).toBe(true);
    expect(opensNetwork(destination("ambiguous", "reconcile"))).toBe(true);
    expect(opensNetwork(destination("rejected", "retry", { error_action: "open_provider" }))).toBe(
      true,
    );
    expect(opensNetwork(destination("rejected", "retry"))).toBe(false);
    const sent = destination("processing", "reconcile", { status: "publishing" });
    expect(opensNetwork(sent)).toBe(false);
    expect(
      opensNetwork({ ...sent, delivery: { ...sent.delivery!, error_kind: "provider_unknown" } }),
    ).toBe(true);
    expect(opensNetwork(destination("live", "none", { status: "published" }))).toBe(false);
  });
});

test("opens the post, else the account, else the network, always over https", () => {
  const unsure = destination("manual_resolution", "manual_resolution");
  const post = "https://www.instagram.com/p/cups/";
  expect(networkUrl({ ...unsure, external_url: post })).toBe(post);
  expect(networkUrl({ ...unsure, external_url: "javascript:alert(1)" })).toBe(
    "https://www.instagram.com/tejoclay/",
  );
  expect(networkUrl({ platform: "twitter" })).toBe("https://x.com/");
  expect(
    networkUrl({
      platform: "linkedin",
      account: { platform: "linkedin", username: "Tejo Clay", display_name: "Tejo Clay" },
    }),
  ).toBe("https://www.linkedin.com/");
  expect(networkUrl({ platform: "mastodon" })).toBe("");
});
