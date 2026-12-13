import { expect, it, vi } from "vitest";
import { OpenPost } from "../index";

it("sends tracked link operations with their retry identity and workspace path", async () => {
  const link = { id: "l 1", short_url: "https://go.example.net/a" };
  const replies = [
    { links: [link] },
    link,
    { data_url: "data:image/svg+xml;base64,PHN2Zy8+" },
    { clicks: 3 },
    { hostname: "go.customer.com" },
  ];
  const fetch = vi.fn(
    async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify(replies.shift()), { status: 200 }),
  );
  const { links } = new OpenPost({ baseUrl: "https://example.test", token: "tok", fetch });

  const created = await links.create("w/1", "launch", [{ destination: "https://example.com/a" }]);
  await links.update("w/1", "l 1", {
    destination: "https://example.com/a",
    revision: 2,
    status: "paused",
  });
  const qr = await links.qr("w/1", "l 1", "svg");
  await links.report("w/1", { publication_id: "p1", days: 7 });
  await links.manageDomain("w/1", "verify", "go.customer.com");

  expect(created).toEqual([link]);
  expect(qr).toBe("data:image/svg+xml;base64,PHN2Zy8+");
  const base = "https://example.test/api/v1/workspaces/w%2F1/links";
  expect(
    fetch.mock.calls.map(([url, init]) => [
      init?.method,
      url,
      init?.body && JSON.parse(String(init.body)),
    ]),
  ).toEqual([
    ["POST", base, { request_id: "launch", links: [{ destination: "https://example.com/a" }] }],
    [
      "PATCH",
      `${base}/l%201`,
      { destination: "https://example.com/a", revision: 2, status: "paused" },
    ],
    ["GET", `${base}/l%201/qr?format=svg`, undefined],
    ["GET", `${base}/report?publication_id=p1&days=7`, undefined],
    ["POST", `${base}/domains`, { action: "verify", hostname: "go.customer.com" }],
  ]);
});
