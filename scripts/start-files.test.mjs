import assert from "node:assert/strict";
import { test } from "node:test";

import { languageFiles, startFiles, withStartFiles } from "./start-files.mjs";

const manifest = {
  "composer.svelte": {
    file: "_app/immutable/chunks/composer.js",
    css: ["_app/immutable/assets/composer.css"],
    imports: ["_shared.js"],
    dynamicImports: ["dialog.svelte"],
  },
  "_shared.js": { file: "_app/immutable/chunks/shared.js", imports: ["composer.svelte"] },
  "dialog.svelte": { file: "_app/immutable/chunks/dialog.js" },
};
const page = (head) =>
  `${head}<script type="application/json" id="openpost-start-files">\n\t[]\n</script>`;

test("a start fetches what the composer imports, not what it opens later", () => {
  assert.deepEqual(startFiles(manifest, ["composer.svelte"]), [
    "_app/immutable/chunks/composer.js",
    "_app/immutable/assets/composer.css",
    "_app/immutable/chunks/shared.js",
  ]);
  assert.throws(() => startFiles(manifest, ["renamed.svelte"]), /renamed\.svelte/);
});

test("a page lists only the files it does not already name", () => {
  const html = withStartFiles(
    page('<link href="/_app/immutable/chunks/shared.js" rel="modulepreload">'),
    startFiles(manifest, ["composer.svelte"]),
    "composer",
  );
  assert.match(html, /data-page="composer">\["chunks\/composer\.js","assets\/composer\.css"\]</);
  assert.throws(() => withStartFiles("<html></html>", []), /no place/);
});

test("a page names the file of each language", () => {
  const languages = languageFiles({
    ...manifest,
    "virtual:openpost-language/pt": { file: "_app/immutable/chunks/words.js" },
  });
  assert.deepEqual(languages, { pt: "chunks/words.js" });
  const html = withStartFiles(page(""), [], undefined, languages);
  assert.match(html, / data-languages='\{"pt":"chunks\/words\.js"\}'>\[\]</);
});
