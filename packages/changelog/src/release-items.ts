/**
 * Presentation helpers for release notes: a tiny inline markdown reader and the rules that
 * separate what changed for people using OpenPost from notes meant for operators and developers.
 * They never rewrite a note; they only read the signals already in CHANGELOG.md.
 */

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; text: string }
  | { type: "link"; text: string; href: string };

const SAFE_HREF = /^https?:\/\/[^\s<>"']+$/i;

// Pair whole backtick runs of equal length. An unmatched run stays literal,
// even when a shorter marker occurs later in the note.
function codeDelimiters(source: string) {
  const prior = new Map<number, number>();
  const runs = new Map<number, { width: number; close?: number }>();
  for (const match of source.matchAll(/`+/g)) {
    const width = match[0].length;
    const start = prior.get(width);
    if (start !== undefined) runs.set(start, { width, close: match.index });
    runs.set(match.index, { width });
    prior.set(width, match.index);
  }
  return runs;
}

/**
 * Reads bold, inline code and links. Everything else, including HTML, stays literal text, and a
 * marker without its closing pair is kept as typed. Links keep only http(s) targets.
 */
export function parseInline(source: string): Inline[] {
  const tokens: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) tokens.push({ type: "text", text });
    text = "";
  };
  const runs = codeDelimiters(source);
  let index = 0;
  while (index < source.length) {
    const run = runs.get(index);
    if (run) {
      if (run.close === undefined) {
        text += source.slice(index, index + run.width);
        index += run.width;
        continue;
      }
      flush();
      const content = source.slice(index + run.width, run.close);
      tokens.push({ type: "code", text: content.trim() || content });
      index = run.close + run.width;
      continue;
    }
    const rest = source.slice(index);
    const strong = /^\*\*(?!\s)([^*]+?)(?<!\s)\*\*/.exec(rest);
    if (strong) {
      flush();
      tokens.push({ type: "strong", text: strong[1] });
      index += strong[0].length;
      continue;
    }
    const link = /^\[([^[\]\n]+)\]\(([^()\s]+)\)/.exec(rest);
    if (link) {
      flush();
      tokens.push(
        SAFE_HREF.test(link[2])
          ? { type: "link", text: link[1], href: link[2] }
          : { type: "text", text: link[1] },
      );
      index += link[0].length;
      continue;
    }
    text += source[index];
    index += 1;
  }
  flush();
  return tokens;
}

/** Only a final link to an OpenPost clip is a playable release demo. */
export function releaseDemo(item: Inline[]): string | undefined {
  const last = item.at(-1);
  if (
    last?.type === "link" &&
    /^https:\/\/openpo\.st\/changelog-clips\/[a-z0-9]+(?:-[a-z0-9]+)*\.mp4$/.test(last.href)
  ) {
    return last.href;
  }
}

/** A clip can be linked from more than one note. Keep the first caption in reading order. */
export function releaseDemos(groups: Group[]) {
  const demos = new Map<string, Inline[]>();
  for (const { items } of groups) {
    for (const item of items) {
      const url = releaseDemo(item);
      if (url && !demos.has(url)) demos.set(url, item.slice(0, -1));
    }
  }
  return demos;
}

/** The note's text as a reader sees it, without markers. */
export function plainText(tokens: Inline[]): string {
  return tokens.map((token) => token.text).join("");
}

/** Keeps the first sentence of a long note. Breaks only in plain text, never inside code or links. */
export function firstSentence(tokens: Inline[], longerThan = 160): Inline[] {
  if (plainText(tokens).length <= longerThan) return tokens;
  const result: Inline[] = [];
  for (const token of tokens) {
    if (token.type === "text") {
      const end = /[.!?](?=\s+[A-Z"“(])/.exec(token.text);
      if (end) {
        result.push({ type: "text", text: token.text.slice(0, end.index + 1) });
        return result;
      }
    }
    result.push(token);
  }
  return result;
}

/** Group titles written for people who run or build on OpenPost rather than use it. */
const OPERATOR_GROUP =
  /\b(upgrade|operators?|operations|self-?host(ing|ed|ers?)?|configuration|maintenance|documentation|docs|tests?|ci|internal|developers?|marketing|commit summary)\b/i;

export function isOperatorGroup(title: string): boolean {
  return OPERATOR_GROUP.test(title);
}

const ENV_VAR = /^[A-Z][A-Z0-9]*_[A-Z0-9_]+(=.*)?$/;
const CLI = /^(openpost\s|--[a-z])/;
const SOURCE_PATH = /^(apps|packages|internal|cmd|scripts)\/|\.(go|ts|sql|mjs)$/;
const SCOPE = /^[a-z_]+[:.][a-z_.]+$/;
const BUILD_PROCESS = /\b(CI|before tagging|test fixtures|test suites?)\b/;
// An API field or parameter: `grant_types`, `mention_policy: "everyone"`, `step=code_exchange`.
const API_FIELD = /^[a-z]+(_[a-z0-9]+)+\b|^[a-z_]+=/;
const OPERATOR_SUBJECT = /^(self-hosted\s+)?instances?\b/i;

/**
 * A note is operator-only when its own words point there: it opens with code (a command, a
 * package or a renamed API), names an environment variable, a CLI command or flag, a source path
 * or a migration number, names OAuth scopes or an API field, is mostly code, is addressed to
 * whoever runs an instance, or is about the build pipeline.
 * Kept conservative: an ordinary note with a plain code word or two stays visible.
 */
export function isOperatorItem(source: string): boolean {
  const tokens = parseInline(source.trim());
  const code = tokens.filter((token) => token.type === "code").map((token) => token.text);
  if (tokens[0]?.type === "code") return true;
  if (
    code.some(
      (text) =>
        ENV_VAR.test(text) || CLI.test(text) || SOURCE_PATH.test(text) || API_FIELD.test(text),
    )
  ) {
    return true;
  }
  if (OPERATOR_SUBJECT.test(source.trim())) return true;
  if (/\bscopes?\b/i.test(source) && code.some((text) => SCOPE.test(text))) return true;
  if (/\bmigrations?\s+\d+/i.test(source)) return true;
  if (code.length >= 4) return true;
  return BUILD_PROCESS.test(plainText(tokens));
}

const TECHNICAL =
  /\b(OAuth|API|SDK|CLI|MCP|HTTP|JSON|tokens?|endpoints?|webhooks?|schemas?|provider (settings?|notices?))\b/;

/** A note a visitor can read without knowing how OpenPost is built. Chooses highlights only. */
export function readsPlain(tokens: Inline[]): boolean {
  return tokens.every((token) => token.type !== "code") && !TECHNICAL.test(plainText(tokens));
}

/**
 * Notes about OpenPost's own websites (docs, help centre, guides, changelog, marketing site) or
 * addressed to developers. "Guides" counts only as a noun, so "the composer guides you" stays in.
 */
const OFF_PRODUCT =
  /\b(documentation|docs|help (centre|center)|changelog|marketing (site|page)|website|developers?|coding agents?)\b|\b(the|our|new|every|each|all|setup|self-hosting|how-to)\s+guides?\b/i;

/** A capability a customer would use in the app, said in plain words. Chooses highlights. */
export function isHighlight(tokens: Inline[]): boolean {
  return readsPlain(tokens) && !OFF_PRODUCT.test(plainText(tokens));
}

/** Plain kinds for the change headings the release notes use; anything else keeps its own title. */
const KIND_BY_TITLE = new Map([
  ["added", "New"],
  ["features", "New"],
  ["changed", "Improved"],
  ["improved", "Improved"],
  ["improvements", "Improved"],
  ["performance", "Improved"],
  ["fixed", "Fixed"],
  ["fixes", "Fixed"],
  ["security", "Security"],
  ["removed", "Removed"],
  ["deprecated", "Removed"],
  ["breaking", "Breaking"],
]);
const KIND_ORDER = ["New", "Improved", "Fixed", "Security", "Breaking", "Removed"];

export type Group = { kind: string; items: Inline[][] };
export type ReleaseView = {
  userTotal: number;
  lead: Group[];
  more: Group[];
  operator: Group[];
  operatorTotal: number;
};

function kindOf(title: string) {
  return KIND_BY_TITLE.get(title.toLowerCase()) ?? title;
}

function rank(kind: string) {
  const index = KIND_ORDER.indexOf(kind);
  return index === -1 ? KIND_ORDER.length : index;
}

/** Merge groups of the same kind and order them New, Improved, Fixed, then the rest. */
function collect(entries: Array<{ kind: string; item: string }>): Group[] {
  const groups = new Map<string, Group>();
  for (const { kind, item } of entries) {
    const group = groups.get(kind) ?? { kind, items: [] };
    groups.set(kind, group);
    group.items.push(parseInline(item));
  }
  return [...groups.values()].sort((a, b) => rank(a.kind) - rank(b.kind));
}

function count(groups: Group[]) {
  return groups.reduce((total, group) => total + group.items.length, 0);
}

/** Split groups into the first `limit` items and the rest, keeping each part grouped. */
function splitGroups(groups: Group[], limit: number) {
  const lead: Group[] = [];
  const more: Group[] = [];
  let left = limit;
  for (const group of groups) {
    const head = group.items.slice(0, Math.max(0, left));
    const tail = group.items.slice(head.length);
    left -= head.length;
    if (head.length > 0) lead.push({ ...group, items: head });
    if (tail.length > 0) more.push({ ...group, items: tail });
  }
  return { lead, more };
}

export function presentRelease(
  groups: Array<{ title: string; items: string[] }>,
  leadCount = 4,
): ReleaseView {
  const user: Array<{ kind: string; item: string }> = [];
  const operator: Array<{ kind: string; item: string }> = [];
  for (const group of groups) {
    const operatorGroup = isOperatorGroup(group.title);
    for (const item of group.items) {
      const target = operatorGroup || isOperatorItem(item) ? operator : user;
      target.push({ kind: operatorGroup ? group.title : kindOf(group.title), item });
    }
  }
  const userGroups = collect(user);
  const operatorGroups = collect(operator);
  return {
    userTotal: count(userGroups),
    ...splitGroups(userGroups, leadCount),
    operator: operatorGroups,
    operatorTotal: count(operatorGroups),
  };
}
