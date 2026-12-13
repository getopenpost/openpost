import { expect, test } from "bun:test";

import type { Publication } from "./query-cache";
import { publicationContentUpdate } from "./publication-content";
import {
  anchoredTrackedLinks,
  linkDomains,
  linkEligibility,
  linkRanges,
  projectTrackedLinks,
  readTrackedLinks,
  trackableLinks,
  trackedLinksForSave,
} from "./tracked-links";

const url = "https://acme.com/launch";
const choice = (account: string, start: number, short = `https://go.acme.com/${account}`) => ({
  account_id: account,
  link_id: `link-${account}`,
  url,
  short_url: short,
  start,
  end: start + 23,
});

function draftOf({
  body,
  links = [],
  renditions = [],
}: {
  body: string;
  links?: unknown[];
  renditions?: unknown[];
}) {
  const snapshot = {
    source_text: body,
    segments: [
      {
        id: "first",
        position: 0,
        body,
        title: "",
        description: "",
        settings: { poll: { question: "Which?" }, tracked_links: links },
        media: [],
      },
    ],
    renditions,
  } as unknown as Publication;
  return {
    snapshot,
    body,
    canonicalTextEdits: {},
    renditionTextEdits: {},
    annotatedRenditionEdits: {},
    trackedLinks: anchoredTrackedLinks(snapshot),
  };
}

test("ranges are UTF-8 bytes and leave sentence punctuation out", () => {
  // "é" is two bytes and "🚀" is four, so "é🚀 " is seven.
  expect(linkRanges(`é🚀 ${url}. (see ${url})`)).toEqual([
    { url, start: 7, end: 30 },
    { url, start: 37, end: 60 },
  ]);
});

test("ranges leave Arabic and CJK sentence punctuation out but keep it inside a URL", () => {
  const urls = (text: string) => linkRanges(text).map((range) => range.url);
  expect(urls("مرحبا https://مثال.com/ص؟ و https://b.com، https://c.com؛ https://d.com۔")).toEqual([
    "https://مثال.com/ص",
    "https://b.com",
    "https://c.com",
    "https://d.com",
  ]);
  expect(
    urls(
      "見て https://a.com/x。 https://b.com/y、 https://c.com！ https://d.com？ https://e.com，",
    ),
  ).toEqual([
    "https://a.com/x",
    "https://b.com/y",
    "https://c.com",
    "https://d.com",
    "https://e.com",
  ]);
  expect(urls("https://a.com/ص؟x=1، https://b.com/a。b")).toEqual([
    "https://a.com/ص؟x=1",
    "https://b.com/a。b",
  ]);
});

test("editing around a web-tracked link moves it and saving keeps the other settings", () => {
  const draft = draftOf({ body: `Read ${url}`, links: [choice("x", 5)] });
  const body = `🚀 Read ${url} today`;
  const edited = { ...draft, body, canonicalTextEdits: { first: { body } } };
  const links = trackedLinksForSave(edited, ["x"]);
  expect(links).toEqual({ first: [choice("x", 10)] });
  const update = publicationContentUpdate(draft.snapshot, body, [], undefined, undefined, links);
  expect(update.segments?.[0]).toMatchObject({
    body,
    settings: { poll: { question: "Which?" }, tracked_links: [choice("x", 10)] },
  });
});

test("an untouched draft saves no segments, while clearing a link saves the original", () => {
  const draft = draftOf({ body: `Read ${url}`, links: [choice("x", 5)] });
  const save = (links: ReturnType<typeof trackedLinksForSave>) =>
    publicationContentUpdate(draft.snapshot, draft.body, [], undefined, undefined, links);
  expect(save(trackedLinksForSave(draft, ["x"])).segments).toBeUndefined();

  const cleared = save(trackedLinksForSave({ ...draft, trackedLinks: {} }, ["x"]));
  expect(cleared.segments?.[0].body).toBe(`Read ${url}`);
  expect(cleared.segments?.[0].settings).toEqual({
    poll: { question: "Which?" },
    tracked_links: [],
  });
});

test("changing the URL itself stops tracking it", () => {
  const draft = draftOf({ body: `Read ${url}`, links: [choice("x", 5)] });
  const body = `Read ${url}-two`;
  expect(trackedLinksForSave({ ...draft, body }, ["x"])).toEqual({ first: [] });
});

test("shared text edits leave an account with its own text alone", () => {
  const own = `My version ${url}`;
  const draft = draftOf({
    body: `Read ${url}`,
    links: [choice("x", 5), choice("bsky", 11)],
    renditions: [
      { social_account_id: "x", segments: [{ position: 0, publication_segment_id: "first" }] },
      {
        social_account_id: "bsky",
        segments: [{ position: 0, publication_segment_id: "first", body_override: own }],
      },
    ],
  });
  const body = `Now read ${url}`;
  expect(trackedLinksForSave({ ...draft, body }, ["x", "bsky"])).toEqual({
    first: [choice("x", 9), choice("bsky", 11)],
  });

  const edited = {
    ...draft,
    renditionTextEdits: { bsky: { "segment:0": `Mine ${url}` } },
  };
  expect(trackedLinksForSave(edited, ["x", "bsky"])).toEqual({
    first: [choice("x", 5), choice("bsky", 5)],
  });
  // A removed account takes its choice with it.
  expect(trackedLinksForSave(draft, ["x"])).toEqual({ first: [choice("x", 5)] });
});

test("deleting one of two identical links keeps the other account range exact", () => {
  const draft = draftOf({ body: `${url} and ${url}`, links: [choice("x", 28)] });
  expect(trackedLinksForSave({ ...draft, body: `and ${url}` }, ["x"])).toEqual({
    first: [choice("x", 4)],
  });
  expect(trackedLinksForSave({ ...draft, body: `${url} and ` }, ["x"])).toEqual({
    first: [],
  });
});

test("one whole-thread text keeps its saved choices and offers no new ones", () => {
  const draft = draftOf({ body: `Read ${url}` });
  const first = draft.snapshot.segments![0];
  const snapshot = {
    ...draft.snapshot,
    segments: [
      { ...first, settings: { tracked_links: [choice("x", 5)] } },
      { ...first, id: "second", position: 1, body: "Reply", settings: {} },
    ],
    renditions: [
      {
        social_account_id: "x",
        segments: [
          { position: 0, publication_segment_id: "first", body_override: `All of it ${url}` },
        ],
      },
    ],
  } as unknown as Publication;
  const joined = { ...draft, snapshot, trackedLinks: anchoredTrackedLinks(snapshot) };
  expect(trackedLinksForSave(joined, ["x"])).toEqual({ first: [choice("x", 5)], second: [] });
  expect(trackableLinks(joined, ["x"])).toEqual([]);
});

test("offers each URL once with the accounts that publish it, skipping mentions", () => {
  const draft = draftOf({ body: `${url} ${url}`, links: [choice("x", 24)] });
  const rows = trackableLinks(draft, ["x", "bsky"]);
  expect(rows.map((row) => row.accounts.map(({ link }) => link?.link_id))).toEqual([
    [undefined, undefined],
    ["link-x", undefined],
  ]);
  const mention = { start: 0, end: 23, text: url } as never;
  const overlapped = {
    ...draft,
    canonicalTextEdits: { first: { body: draft.body, mentions: [mention] } },
  };
  expect(trackableLinks(overlapped, ["x"])).toHaveLength(1);
});

test("outgoing text swaps tracked URLs once and moves later mentions", () => {
  const content = `é ${url} @sam`;
  const mention = { start: 27, end: 31, text: "@sam" } as never;
  const projected = projectTrackedLinks({ content, mentions: [mention] }, [
    choice("x", 3, "https://go.co/a"),
  ]);
  expect(projected.content).toBe("é https://go.co/a @sam");
  expect(projected.mentions).toMatchObject([{ start: 19, end: 23 }]);
  const stale = { content };
  expect(projectTrackedLinks(stale, [choice("x", 4)])).toBe(stale);
});

test("never preselects private, shortened or managed links", () => {
  const hosts = ["go.acme.com"];
  expect(linkEligibility(url, hosts)).toBe("ready");
  expect(linkEligibility("https://go.acme.com/a", hosts)).toBe("managed");
  for (const quiet of ["https://bit.ly/a", `${url}?token=1`, "https://acme.com/invite/a"])
    expect(linkEligibility(quiet, hosts)).toBe("quiet");
  for (const blocked of ["http://localhost:3000", "http://192.168.1.2/a", "ftp://acme.com", "acme"])
    expect(linkEligibility(blocked, hosts)).toBe("blocked");
});

test("ignores malformed saved choices", () => {
  expect(readTrackedLinks({ tracked_links: [choice("x", 5), { url }, null] })).toEqual([
    choice("x", 5),
  ]);
  expect(readTrackedLinks({ tracked_links: "x" })).toEqual([]);
});

test("offers the managed host without a domain row, but never a disabled domain", () => {
  const domain = (hostname: string, status: "active" | "pending" | "disabled") => ({
    id: hostname,
    hostname,
    status,
    shared: false,
  });
  expect(
    linkDomains({ default_domain: "opnp.st", domains: [domain("go.acme.com", "active")] }),
  ).toEqual(["opnp.st", "go.acme.com"]);
  expect(
    linkDomains({
      default_domain: "go.acme.com",
      domains: [domain("go.acme.com", "disabled"), domain("new.acme.com", "pending")],
    }),
  ).toEqual([]);
});
