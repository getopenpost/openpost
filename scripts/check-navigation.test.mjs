import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { findRawNavigation, moduleReader } from "./check-navigation.mjs";

const lines = (file, source, openModule) =>
  findRawNavigation(file, source, openModule).map(({ line }) => line);

const router = "import { goto } from '$app/navigation'; import { page } from '$app/state';";
const helpers = [
  "import { externalHref, ownPath } from '#lib/leave-app.ts';",
  "import { resolveAppPath } from '#lib/app-path.ts';",
  "import { resolve } from '$app/paths';",
].join(" ");
/** A component with its script on the first line and its markup on the second. */
const component = (markup, script = "") =>
  `<script lang="ts">${helpers} ${script}</script>\n${markup}`;

test("raw navigation to a dynamic address is rejected in scripts", () => {
  for (const source of [
    "window.location.assign(next);",
    "location.replace(response.url);",
    "window.location.href = target;",
    "globalThis.location = target;",
    "window.location['href'] = target;",
    "window.location['assign'](target);",
    "location.href += target;",
    "tab.location.replace(target);",
    "window.open(post.url, '_blank');",
    "window['open'](post.url);",
    "window.open?.(post.url);",
    "window.open(`https://${host}/`);",
    "open(post.url);",
  ])
    assert.deepEqual(lines("page.ts", source), [1], source);
  for (const source of ["Linking.openURL(url);", "void WebBrowser.openBrowserAsync(post.url);"])
    assert.deepEqual(lines("screen.tsx", source), [1], source);
});

test("reading the location and opening fixed addresses stay allowed", () => {
  for (const source of [
    "const here = window.location.href;",
    "window.location.reload();",
    "window.open('about:blank', '_blank');",
    "history.replaceState(null, '', url);",
    "name.replace(a, b);",
    "dialog.open(url);",
    "let location = frame.module; location = `${location}:1`;",
    "import { open } from './panel'; open(url);",
    "function start(open: (u: string) => void) { open(url); }",
  ])
    assert.deepEqual(lines("page.ts", source), [], source);
  assert.deepEqual(lines("screen.tsx", "Linking.openURL('https://openpo.st/docs');"), []);
});

test("the router receives only addresses of the app", () => {
  for (const source of [
    "goto(target);",
    "goto(post.url);",
    "goto(next());",
    "goto(page.url.searchParams.get('next') ?? '/');",
    "goto(page.data.next);",
    "goto(new URL(target));",
    "goto(new URL(page.url.searchParams.get('next')!, page.url));",
    "goto(`${url.pathname}${url.search}`);",
    "goto(`/${target}`);",
    "goto('/' + target);",
    "goto(`https://${host}/`);",
    "goto(ready ? resolve('/') : target);",
    "const target = post.url; goto(target);",
    "let target = resolve('/'); target = post.url; goto(target);",
    "const go = (target: string) => goto(target);",
    "const next = (id: string) => { if (id) return resolve('/'); return id; }; goto(next(id));",
    "function resolveAppPath(path: string) { return path; } goto(resolveAppPath(next));",
  ]) {
    const own = source.includes("function resolveAppPath")
      ? "import { resolve } from '$app/paths';"
      : helpers;
    assert.deepEqual(lines("page.ts", `${router} ${own}\n${source}`), [2], source);
  }
  assert.deepEqual(
    lines("page.ts", "import { goto as open } from '$app/navigation';\nopen(target);"),
    [2],
  );
  for (const source of [
    "goto('/calendar');",
    "goto(resolve('/posts/[id]', { id }));",
    "goto(resolveAppPath(next));",
    "goto(ownPath(target));",
    "goto(`/posts/${id}`);",
    "goto(`?tab=${tab}`);",
    "goto(`${resolve('/posts')}?tab=${tab}`);",
    "goto(page.url.href);",
    "const url = new URL(page.url.href); url.searchParams.set('tab', tab); goto(url);",
    "const url = new URL(window.location.href); goto(url.href);",
    "goto(new URL(location.href));",
    "const target = ready ? resolve('/') : resolveAppPath(next); goto(target);",
    "let target = resolve('/'); target = resolveAppPath(next); goto(target);",
    "function postPath(id: string) { return resolve('/posts/[id]', { id }); } goto(postPath(id));",
    "const postPath = (id: string) => resolveAppPath(`/posts/${id}`); goto(postPath(id));",
    "const href = postPath(id); function postPath(id: string) { return resolve('/'); } goto(href);",
    "router.goto(target);",
  ])
    assert.deepEqual(lines("page.ts", `${router} ${helpers}\n${source}`), [], source);
});

test("an address in a link must be checked", () => {
  for (const markup of [
    "<a href={post.external_url}>x</a>",
    "<Button href={item.provider_post_url!}>x</Button>",
    "<a href={post.external_url || undefined}>x</a>",
    "<a href={ready ? post.url : undefined}>x</a>",
    "<a href={link(attachment)}>x</a>",
    "<a href='{post.url}'>x</a>",
    "<a href={`${post.url}?a=1`}>x</a>",
    "<button onclick={() => window.open(post.url)}>x</button>",
    "{#each posts as { url }}<a href={url}>x</a>{/each}",
    "{#each posts as { url: target }}<a href={target}>x</a>{/each}",
    "{#if post}{@const url = post.external_url}<a href={url}>x</a>{/if}",
    "{#if post}{@const target = post.external_url}<a href={target}>x</a>{/if}",
  ])
    assert.deepEqual(lines("row.svelte", component(markup)), [2], markup);
  for (const script of [
    "const target = item.url;",
    "const target = $derived(item.url);",
    "const { url: target } = item;",
    "let target = ''; target = item.url;",
    "const first = item.url; const target = first;",
  ])
    assert.deepEqual(lines("row.svelte", component("<a href={target}>x</a>", script)), [2], script);
  assert.deepEqual(
    lines("row.svelte", component("<a href={target()}>x</a>", "const target = () => item.url;")),
    [2],
  );
  assert.deepEqual(
    lines(
      "row.svelte",
      "<script lang='ts'>\n\tconst url = $derived(post.url);\n\tlocation.assign(url);\n</script>\n<a href={url}>x</a>",
    ),
    [3, 5],
  );
  assert.deepEqual(lines("row.tsx", "const a = <a href={post.url}>x</a>;"), [1]);
});

test("a spread cannot carry an unchecked address", () => {
  for (const [markup, script] of [
    ["<a {...{ href: post.url }}>x</a>"],
    ["<Button {...{ href: post.url }}>x</Button>"],
    ["<Button {...attributes}>x</Button>", "const attributes = $derived({ href: post.url });"],
    ["<Button {...link()}>x</Button>", "const link = () => ({ class: 'a', href: post.url });"],
    ["<Button {...post.url ? { href: post.url } : {}}>x</Button>"],
    ["<a {...item.attributes}>x</a>"],
    ["<a {...attributes}>x</a>", "import { attributes } from './row';"],
    ["<a href={externalHref(post.url)} {...item.attributes}>x</a>"],
  ])
    assert.deepEqual(lines("row.svelte", component(markup, script)), [2], markup);
  for (const [markup, script] of [
    ["<a {...{ href: externalHref(post.url) }}>x</a>"],
    ["<Button {...attributes}>x</Button>", "const attributes = { target: '_blank' };"],
    ["<a {...item.attributes} href={externalHref(post.url)}>x</a>"],
    ["<a {...rest}>x</a>", "let { class: className, ...rest } = $props();"],
    ["<div {...item.attributes}>x</div>"],
  ])
    assert.deepEqual(lines("row.svelte", component(markup, script)), [], markup);
  assert.deepEqual(lines("row.tsx", "const a = <Link {...{ href: post.url }} />;"), [1]);
});

test("the page's query and data are not trusted", () => {
  const script = "import { page } from '$app/state';";
  for (const markup of [
    "<a href={page.url.searchParams.get('next')}>x</a>",
    "<a href={page.data.next}>x</a>",
    "<a href={page.params.target}>x</a>",
  ])
    assert.deepEqual(lines("row.svelte", component(markup, script)), [2], markup);
  for (const markup of ["<a href={page.url.pathname}>x</a>", "<a href={page.url.href}>x</a>"])
    assert.deepEqual(lines("row.svelte", component(markup, script)), [], markup);
});

test("a helper counts only from the module that checks", () => {
  const link = "<a href={externalHref(post.url)}>x</a>";
  for (const script of [
    "import { externalHref } from './links';",
    "const externalHref = (address: string) => address;",
    "",
  ])
    assert.deepEqual(
      lines("row.svelte", `<script lang="ts">${script}</script>\n${link}`),
      [2],
      script,
    );
  for (const script of [
    "import { externalHref } from '#lib/leave-app.ts';",
    "import { externalHref } from '#lib/web-address.ts';",
  ])
    assert.deepEqual(
      lines("row.svelte", `<script lang="ts">${script}</script>\n${link}`),
      [],
      script,
    );
  assert.deepEqual(
    lines(
      "row.svelte",
      "<script lang='ts'>import { externalHref as safe } from '#lib/leave-app.ts';</script>\n<a href={safe(post.url)}>x</a>",
    ),
    [],
  );
});

test("checked addresses and own paths stay allowed", () => {
  for (const markup of [
    "<a href='https://openpo.st'>x</a>",
    "<a href={externalHref(post.external_url)}>x</a>",
    "<a href={externalHref(post.external_url) ?? 'https://openpo.st'}>x</a>",
    "<a href={resolve('/login')}>x</a>",
    "<a href={`/posts/${post.url}`}>x</a>",
    "{#if post}{@const url = externalHref(post.url)}<a href={url}>x</a>{/if}",
    "{#if post}{@const href = externalHref(post.url)}<a {href}>x</a>{/if}",
    "<a href={ready ? externalHref(post.url) : undefined}>x</a>",
  ])
    assert.deepEqual(lines("row.svelte", component(markup)), [], markup);
});

test("an imported value is allowed only when it is written as a constant", () => {
  const folder = mkdtempSync(join(tmpdir(), "navigation-"));
  try {
    writeFileSync(
      join(folder, "links.ts"),
      [
        "const site = 'https://openpo.st';",
        "export const docsUrl = `${site}/docs`;",
        "export const postUrl = window.post.url;",
        "export let nextUrl = site; nextUrl = window.post.url;",
      ].join("\n"),
    );
    const readerFor = moduleReader(folder);
    const check = (name) =>
      lines(
        "row.svelte",
        `<script lang='ts'>import { ${name} } from './links';</script>\n<a href={${name}}>x</a>`,
        readerFor(join(folder, "row.svelte")),
      );
    assert.deepEqual(check("docsUrl"), []);
    assert.deepEqual(check("postUrl"), [2]);
    assert.deepEqual(check("nextUrl"), [2]);
    assert.deepEqual(check("missingUrl"), [2]);
  } finally {
    rmSync(folder, { recursive: true });
  }
});
