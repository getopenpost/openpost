import assert from "node:assert/strict";
import test from "node:test";

import { findRawNavigation } from "./check-navigation.mjs";

const lines = (file, source) => findRawNavigation(file, source).map(({ line }) => line);

test("raw navigation to a dynamic address is rejected in scripts", () => {
  for (const source of [
    "window.location.assign(next);",
    "location.replace(response.url);",
    "window.location.href = target;",
    "globalThis.location = target;",
    "window.location['href'] = target;",
    "location.href += target;",
    "tab.location.replace(target);",
    "window.open(post.url, '_blank');",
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
    "{#if post}{@const url = post.external_url}<a href={url}>x</a>{/if}",
  ])
    assert.deepEqual(lines("row.svelte", `<script lang="ts"></script>\n${markup}`), [2], markup);
  assert.deepEqual(
    lines(
      "row.svelte",
      "<script lang='ts'>\n\tconst url = $derived(post.url);\n\tlocation.assign(url);\n</script>\n<a href={url}>x</a>",
    ),
    [3, 5],
  );
  assert.deepEqual(lines("row.tsx", "const a = <a href={post.url}>x</a>;"), [1]);
});

test("checked addresses, own paths and imported constants stay allowed", () => {
  for (const markup of [
    "<a href='https://openpo.st'>x</a>",
    "<a href={externalHref(post.external_url)}>x</a>",
    "<a href={resolve('/login')}>x</a>",
    "<a href={`/posts/${post.url}`}>x</a>",
    "{#if post}{@const url = externalHref(post.url)}<a href={url}>x</a>{/if}",
    "<a href={ready ? externalHref(post.url) : undefined}>x</a>",
  ])
    assert.deepEqual(lines("row.svelte", markup), [], markup);
  assert.deepEqual(
    lines(
      "row.svelte",
      "<script lang='ts'>\n\timport { docsUrl } from './links';\n</script>\n<a href={docsUrl}>x</a>",
    ),
    [],
  );
});
