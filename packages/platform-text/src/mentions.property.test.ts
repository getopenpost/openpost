/// <reference types="node" />
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  joinPostText,
  mentionTarget,
  postTextForDestination,
  readMentionMetadata,
  remapMentionMetadata,
  type MentionProfile,
  type MentionTarget,
  type PostTextValue,
  type TextMention,
} from "./mentions";

// The same cases on every run. OPENPOST_PBT_SEED=<n> explores others.
const settings = {
  seed: Number(process.env.OPENPOST_PBT_SEED) || 0x5eed1234,
  numRuns: 150,
};

const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const slice = (text: string, start: number, end: number) =>
  Buffer.from(text, "utf8").subarray(start, end).toString("utf8");
/** Go's strings.TrimSpace: Unicode White_Space, so NEL goes and a byte order mark stays. */
const goTrimSpace = (text: string) => text.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "");

const prose = fc.string({
  unit: fc.oneof(
    fc.constantFrom(" ", "\n", "\t", "\u0085", "\ufeff", "\u00a0", "\u2028", "\u200d", "\ufe0f"),
    fc.constantFrom("a", "é", "e\u0301", "日", "ש", "م", "🚀", "👩‍👩‍👧‍👦", "🇵🇹", "क्ष"),
    fc.string({ unit: "grapheme", minLength: 1, maxLength: 1 }),
  ),
  maxLength: 8,
});
// "@" and ";" appear only in labels, so each numbered label is unique in its text.
const filler = prose.map((text) => text.replace(/[@;]/g, "."));
const label = (index: number, name: string) => `@${index}${name.replace(/[@;]/g, ".")};`;
const role = (id: number): MentionTarget => ({
  provider: "discord",
  kind: "role",
  id: `${id}`,
});

function annotate(gaps: readonly string[], labels: readonly string[], order = labels.keys()) {
  let body = gaps[0] ?? "";
  const mentions: TextMention[] = [];
  let gap = 1;
  for (const index of order) {
    const start = bytes(body);
    const text = labels[index]!;
    body += text;
    mentions.push({ start, end: bytes(body), text, target: role(index) });
    body += gaps[gap++] ?? "";
  }
  return { body, mentions } satisfies PostTextValue;
}

const labels = fc
  .array(prose, { minLength: 1, maxLength: 4 })
  .map((names) => names.map((name, index) => label(index, name)));
const authored = fc
  .tuple(fc.array(filler, { minLength: 5, maxLength: 5 }), labels)
  .map(([gaps, names]) => annotate(gaps, names));

function expectExactSpans(body: string, mentions: readonly TextMention[]) {
  let previousEnd = 0;
  for (const span of mentions) {
    expect(span.start).toBeGreaterThanOrEqual(previousEnd);
    expect(slice(body, span.start, span.end)).toBe(span.text);
    previousEnd = span.end;
  }
  expect(previousEnd).toBeLessThanOrEqual(bytes(body));
}

describe("mention spans", () => {
  it("reads back every valid UTF-8 byte span unchanged", async () => {
    await fc.assert(
      fc.property(authored, ({ body, mentions }) => {
        expectExactSpans(body, mentions);
        expect(readMentionMetadata(body, { version: 1, spans: mentions })).toEqual({
          version: 1,
          spans: mentions,
        });
      }),
      settings,
    );
  });

  it("follows each unique label through a rewrite of the text around it", async () => {
    const rewrite = labels.chain((names) =>
      fc.record({
        names: fc.constant(names),
        before: fc.array(filler, { minLength: 5, maxLength: 5 }),
        after: fc.array(filler, { minLength: 5, maxLength: 5 }),
        order: fc.shuffledSubarray([...names.keys()], {
          minLength: names.length,
        }),
      }),
    );
    await fc.assert(
      fc.property(rewrite, ({ names, before, after, order }) => {
        const source = annotate(before, names);
        const expected = annotate(after, names, order.values());
        const result = remapMentionMetadata(source.body, expected.body, {
          version: 1,
          spans: source.mentions,
        });
        expect(result?.spans).toEqual(expected.mentions);
      }),
      settings,
    );
  });

  it("joins sources with the server's trimming and keeps every span on its label", async () => {
    await fc.assert(
      fc.property(fc.array(fc.oneof(authored, prose), { maxLength: 4 }), (sources) => {
        const values = sources.map((source): PostTextValue =>
          typeof source === "string" ? { body: source } : source,
        );
        const joined = joinPostText(values);
        expect(joined.body).toBe(
          values
            .map((value) => goTrimSpace(value.body))
            .filter(Boolean)
            .join("\n\n"),
        );
        expectExactSpans(joined.body, joined.mentions ?? []);
        expect(joined.mentions?.map(({ text, target }) => ({ text, target }))).toEqual(
          values.some((value) => value.mentions)
            ? values.flatMap((value) =>
                (value.mentions ?? []).map(({ text, target }) => ({
                  text,
                  target,
                })),
              )
            : undefined,
        );
      }),
      settings,
    );
  });

  it.each([
    ["keeps a byte order mark, as the server does", "\ufeff@a", "\ufeff@a", 3],
    ["drops a next-line control, as the server does", "\u0085@a", "@a", 0],
  ])("%s", (_name, body, expected, start) => {
    const mention = {
      start: bytes(body) - 2,
      end: bytes(body),
      text: "@a",
      target: role(1),
    };
    expect(joinPostText([{ body, mentions: [mention] }])).toEqual({
      body: expected,
      mentions: [{ ...mention, start, end: start + 2 }],
    });
  });
});

describe("saved mention profiles", () => {
  const host = fc
    .tuple(fc.stringMatching(/^[a-z][a-z0-9]{0,6}$/), fc.constantFrom("example", "social"))
    .map((parts) => parts.join("."));
  /** The same instance as someone could have saved it. */
  const spelling = (name: string) =>
    fc
      .tuple(fc.boolean(), fc.boolean())
      .map(([upper, slash]) => `https://${upper ? name.toUpperCase() : name}${slash ? "/" : ""}`);
  const guest = (profiles: MentionProfile[]): MentionTarget => ({
    provider: "workspace",
    kind: "profile",
    id: "guest",
    profiles,
  });
  const project = (profiles: MentionProfile[], authority: string) =>
    postTextForDestination(
      {
        body: "Hi @guest",
        mentions: [{ start: 3, end: 9, text: "@guest", target: guest(profiles) }],
      },
      "mastodon",
      authority,
    ).body;

  it("prefers the destination's own instance over a network-wide profile in any order", async () => {
    const cases = fc
      .uniqueArray(host, { minLength: 2, maxLength: 4 })
      .chain((hosts) =>
        fc.record({
          hosts: fc.constant(hosts),
          saved: fc.tuple(...hosts.map(spelling)),
          destination: spelling(hosts[0]!),
          hasExact: fc.boolean(),
          hasFallback: fc.boolean(),
        }),
      )
      .chain((input) => {
        const profiles: MentionProfile[] = input.saved.map((authority, index) => ({
          provider: "mastodon",
          authority,
          text: `@${input.hosts[index]}`,
        }));
        if (!input.hasExact) profiles.shift();
        if (input.hasFallback) profiles.push({ provider: "mastodon", text: "@everywhere" });
        profiles.push({ provider: "x", text: "@x" });
        return fc.record({
          input: fc.constant(input),
          profiles: fc.shuffledSubarray(profiles, {
            minLength: profiles.length,
          }),
        });
      });
    await fc.assert(
      fc.property(cases, ({ input, profiles }) => {
        const expected = input.hasExact
          ? `@${input.hosts[0]}`
          : input.hasFallback
            ? "@everywhere"
            : "@guest";
        expect(project(profiles, input.destination)).toBe(`Hi ${expected}`);
      }),
      settings,
    );
  });

  it("prefers an exact instance listed after the network-wide profile", () => {
    expect(
      project(
        [
          { provider: "mastodon", text: "@everywhere" },
          {
            provider: "mastodon",
            authority: "https://one.example",
            text: "@one",
          },
        ],
        "https://one.example",
      ),
    ).toBe("Hi @one");
  });

  it("refuses the same instance saved twice under another spelling", async () => {
    await fc.assert(
      fc.property(
        host.chain((name) => fc.tuple(spelling(name), spelling(name))),
        ([first, second]) => {
          const profiles = [first, second].map((authority) => ({
            provider: "mastodon",
            authority,
            text: "@a",
          }));
          expect(mentionTarget(guest(profiles))).toBeNull();
          expect(mentionTarget(guest(profiles.slice(0, 1)))).toEqual(guest(profiles.slice(0, 1)));
        },
      ),
      settings,
    );
  });

  it("refuses an instance repeated with other letter case and a trailing slash", () => {
    expect(
      mentionTarget(
        guest([
          {
            provider: "mastodon",
            authority: "https://ONE.example/",
            text: "@a",
          },
          {
            provider: "mastodon",
            authority: "https://one.example",
            text: "@b",
          },
        ]),
      ),
    ).toBeNull();
  });
});
