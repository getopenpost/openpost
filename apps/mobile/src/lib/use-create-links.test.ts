import { expect, mock, test } from "bun:test";
import type { paths } from "@openpost/api-contract";
import createClient from "openapi-fetch";

import { mockSecureStore } from "../../tests/fixtures/secure-store";
import {
  captureWorkspaceQueryScope,
  markQueryActorChanged,
  markQuerySessionChanged,
} from "./query-session";

mockSecureStore();
mock.module("expo-modules-core", () => ({ uuid: { v4: () => "request" } }));

const { createTrackedLinks } = await import("./use-create-links");

const input = [{ destination: "https://acme.com/launch", domain: "go.acme.com" }];

function server(reply: () => Response) {
  const requests: Request[] = [];
  const client = createClient<paths>({
    baseUrl: "https://mobile.invalid",
    fetch: async (request) => {
      requests.push(request.clone());
      return reply();
    },
  });
  return { client, requests };
}

test("creates links in the captured Workspace with the caller's retry ID", async () => {
  const { client, requests } = server(() => Response.json({ links: [{ id: "link-a" }] }));
  const links = await createTrackedLinks(
    client,
    captureWorkspaceQueryScope("workspace-a"),
    input,
    "request-1",
  );
  expect(links.map(({ id }) => id)).toEqual(["link-a"]);
  expect(new URL(requests[0].url).pathname).toBe("/workspaces/workspace-a/links");
  expect(await requests[0].json()).toEqual({ request_id: "request-1", links: input });
});

test("sends nothing after a Workspace switch and drops a reply for another actor", async () => {
  const { client, requests } = server(() => {
    markQueryActorChanged();
    return Response.json({ links: [{ id: "link-a" }] });
  });
  const stale = captureWorkspaceQueryScope("workspace-a");
  markQuerySessionChanged();
  await expect(createTrackedLinks(client, stale, input, "request-1")).rejects.toThrow(/session/);
  expect(requests).toHaveLength(0);

  const scope = captureWorkspaceQueryScope("workspace-a");
  await expect(createTrackedLinks(client, scope, input, "request-2")).rejects.toThrow(/session/);
  expect(requests).toHaveLength(1);
});

test("shows the server's reason and refuses an incomplete batch", async () => {
  const scope = captureWorkspaceQueryScope("workspace-a");
  const denied = server(() => Response.json({ detail: "Monthly limit reached" }, { status: 403 }));
  await expect(createTrackedLinks(denied.client, scope, input, "a")).rejects.toThrow(
    "Monthly limit reached",
  );
  const short = server(() => Response.json({ links: [] }));
  await expect(createTrackedLinks(short.client, scope, input, "b")).rejects.toThrow(/every link/);
});
