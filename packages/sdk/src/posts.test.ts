import { describe, expect, it, vi } from "vitest";
import { OpenPost, describeVariant, summarizePost } from "./index";
import { MockOpenPost } from "./testing/index";

function recorder() {
  const fetch = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response("{}", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  );
  const client = new OpenPost({
    baseUrl: "https://example.test",
    token: "tok",
    fetch,
  });
  const calls = () =>
    fetch.mock.calls.map(
      ([url, init]) => `${init?.method ?? "GET"} ${url} ${String(init?.body ?? "")}`,
    );
  return { client, calls };
}

describe("posts and variants", () => {
  it("sends variant methods to the API endpoints", async () => {
    const { client, calls } = recorder();
    const inputs = [{ social_account_id: "acc 1", body: "hi" }];

    await client.posts.upsertVariants("p1", 3, inputs);
    await client.posts.deleteVariant("p1", "acc 1", 3, "t");
    await client.posts.retryVariant("p1", "acc 1", "t");

    const [upsert, remove, retry] = calls();
    expect(upsert).toContain("PUT https://example.test/api/v1/publications/p1/renditions ");
    expect(upsert).toContain('"renditions":[{"social_account_id":"acc 1","body":"hi"}]');
    expect(remove).toContain(
      "DELETE https://example.test/api/v1/publications/p1/renditions/acc%201?",
    );
    expect(retry).toContain(
      "POST https://example.test/api/v1/publications/p1/renditions/acc%201/retry?target_key=t",
    );
  });

  it("describes variants and summarizes posts", () => {
    const post = {
      renditions: [{ id: "r1", social_account_id: "a", platform: "x", status: "draft" }],
    } as never;
    expect(summarizePost(post).status).toBe("pending");
    const outcome = describeVariant((post as { renditions: never[] }).renditions[0]!);
    expect(outcome.variantId).toBe("r1");
  });

  it("records mock history under posts operations", async () => {
    const mock = new MockOpenPost();
    const draft = await mock.posts.create({
      workspace_id: "w",
      title: "t",
      content_profile: "short_text",
      source_text: "s",
    } as never);
    const updated = await mock.posts.upsertVariants(draft.id, draft.revision, [
      { social_account_id: "acc_mock", body: "edited" },
    ]);
    expect(updated.renditions[0]?.body).toBe("edited");
    expect(mock.history().map((entry) => entry.operation)).toEqual([
      "posts.create",
      "posts.get",
      "posts.upsertVariants",
    ]);
  });
});
