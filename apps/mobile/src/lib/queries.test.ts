import { describe, expect, test } from "bun:test";
import {
  liveQueryStaleTime,
  openPostQueryKeys,
  queryStaleTime,
  shouldRetryQuery,
  type SocialAccount,
  type Workspace,
} from "@openpost/query-catalog";

import { bootstrap } from "../../tests/fixtures/bootstrap";
import { mockSecureStore } from "../../tests/fixtures/secure-store";

mockSecureStore();

const { accountsOptions, publicationActivityOptions, workspacesOptions } =
  await import("./queries");

test("uses the canonical keys and freshness for mobile publications and accounts", () => {
  expect(publicationActivityOptions("workspace-1", "scheduled")).toMatchObject({
    queryKey: openPostQueryKeys.publications.activity("workspace-1", "scheduled", { limit: 100 }),
    staleTime: liveQueryStaleTime,
    retry: shouldRetryQuery,
  });
  expect(accountsOptions("workspace-1")).toMatchObject({
    queryKey: openPostQueryKeys.accounts("workspace-1"),
    staleTime: queryStaleTime,
    retry: shouldRetryQuery,
  });
});

describe("mobile identity projections", () => {
  const accountFixture: SocialAccount = {
    id: "account-1",
    platform: "mastodon",
    slug: "masto-main",
    account_username: "opener",
    alias: "Main",
    account_avatar_url: "https://cdn.example.com/avatar.png",
    instance_url: "https://masto.example.com",
    is_active: true,
    account_id: "platform-1",
    grant_destination_count: 1,
    messages_enabled: false,
    messaging_supported: false,
    shared_grant: false,
    thread_replies_supported: true,
  };

  const workspaceFixture: Workspace = {
    ...bootstrap().workspaces[0],
    name: "Studio",
    avatar_url: "https://cdn.example.com/workspace.png",
    color: "#123456",
  };

  test("native and Zernio destinations with the same handle remain distinguishable", () => {
    const accounts = accountsOptions("workspace-1").select?.([
      accountFixture,
      { ...accountFixture, id: "imported", publishing_backend: "zernio" },
    ]);
    expect(accounts?.map((row) => row.publishing_backend)).toEqual([undefined, "zernio"]);
  });

  for (const isActive of [true, false]) {
    test(`accounts projection keeps identity and is_active=${isActive}`, () => {
      const account = { ...accountFixture, is_active: isActive };
      expect(accountsOptions("workspace-1").select?.([account])).toEqual([
        {
          id: "account-1",
          platform: "mastodon",
          slug: "masto-main",
          account_username: "opener",
          alias: "Main",
          account_avatar_url: "https://cdn.example.com/avatar.png",
          instance_url: "https://masto.example.com",
          is_active: isActive,
        },
      ]);
    });
  }

  test("workspaces projection keeps avatar and color", () => {
    const projected = workspacesOptions().select?.([workspaceFixture]);
    expect(projected).toEqual([
      {
        id: "workspace-1",
        name: "Studio",
        avatar_url: workspaceFixture.avatar_url,
        color: "#123456",
      },
    ]);
  });
});
