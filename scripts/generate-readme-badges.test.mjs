import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { fetchBadgeData, formatTranslations, renderBadge } from "./generate-readme-badges.mjs";
import { translationCoverage } from "./translation-coverage.mjs";

function response(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
    async text() {
      return typeof body === "string" ? body : JSON.stringify(body);
    },
  };
}

function ghcrPage(total) {
  return response(
    `<span class="d-block color-fg-muted text-small tmp-mb-1">Total downloads</span>\n  <h3 title="${total}">${total}</h3>`,
  );
}

test("fetches truthful counts and paginates every release page", async () => {
  const requests = [];
  const fetchImpl = async (url) => {
    requests.push(url);
    if (url.endsWith("/pkgs/container/openpost")) return ghcrPage(7);
    if (new URL(url).hostname === "api.npmjs.org") {
      if (url.includes("n8n-nodes-openpost")) return response({ downloads: 5 });
      if (url.includes("sdk")) return response({ downloads: 3 });
      return response({ downloads: 2 });
    }
    if (url.endsWith("/openpost")) return response({ stargazers_count: 42 });
    if (url.endsWith("/releases/latest")) return response({ tag_name: "v1.2.3" });
    if (new URL(url).searchParams.get("page") === "1")
      return response([
        { assets: [{ download_count: 4 }, { download_count: 3 }] },
        ...Array.from({ length: 99 }, () => ({ assets: [] })),
      ]);
    return response([{ assets: [{ download_count: 5 }] }]);
  };
  const data = await fetchBadgeData("getopenpost/openpost", {
    token: "secret",
    fetchImpl,
  });
  assert.deepEqual(data, {
    downloads: 29,
    downloadsGithub: 12,
    downloadsNpm: 10,
    downloadsDocker: 7,
    release: "v1.2.3",
    stars: 42,
  });
  assert.ok(requests.some((url) => url.includes("/releases?per_page=100&page=2")));
  assert.ok(
    requests.filter((url) => new URL(url).hostname === "api.npmjs.org").length === 3,
    "every npm package contributes to the total",
  );
  assert.ok(requests.every((url) => !url.includes("/actions/workflows/")));
});

test("fails closed on API errors", async () => {
  await assert.rejects(
    () =>
      fetchBadgeData("getopenpost/openpost", {
        fetchImpl: async (url) =>
          new URL(url).hostname === "api.npmjs.org" || url.includes("/pkgs/container/")
            ? ghcrPage(0)
            : response({}, 500),
      }),
    /GitHub API request failed \(500\)/u,
  );
  await assert.rejects(
    () =>
      fetchBadgeData("getopenpost/openpost", {
        fetchImpl: async (url) => {
          if (url.includes("/pkgs/container/")) return ghcrPage(0);
          if (url.endsWith("/openpost")) return response({ stargazers_count: 1 });
          if (url.endsWith("/releases/latest")) return response({ tag_name: "v1.0.0" });
          if (new URL(url).hostname === "api.npmjs.org") return response({}, 500);
          return response([]);
        },
      }),
    /npm downloads API request failed \(500\)/u,
  );
  await assert.rejects(
    () =>
      fetchBadgeData("getopenpost/openpost", {
        fetchImpl: async (url) => {
          if (url.includes("/pkgs/container/")) return ghcrPage(0);
          if (url.endsWith("/openpost")) return response({ stargazers_count: 1 });
          if (url.endsWith("/releases/latest")) return response({ tag_name: "v1.0.0" });
          if (new URL(url).hostname === "api.npmjs.org") return response({ downloads: "many" });
          return response([]);
        },
      }),
    /invalid download count/u,
  );
});

test("excludes draft releases and rejects malformed release assets", async () => {
  const baseResponses = (releases) => async (url) => {
    if (url.includes("/pkgs/container/")) return ghcrPage(0);
    if (new URL(url).hostname === "api.npmjs.org") return response({ downloads: 0 });
    if (url.endsWith("/openpost")) return response({ stargazers_count: 1 });
    if (url.endsWith("/releases/latest")) return response({ tag_name: "v1.0.0" });
    return response(releases);
  };
  const data = await fetchBadgeData("getopenpost/openpost", {
    fetchImpl: baseResponses([
      { draft: true, assets: [{ download_count: 99 }] },
      { assets: [{ download_count: 2 }] },
    ]),
  });
  assert.equal(data.downloads, 2);
  assert.equal(data.downloadsGithub, 2);
  assert.equal(data.downloadsNpm, 0);
  await assert.rejects(
    () =>
      fetchBadgeData("getopenpost/openpost", {
        fetchImpl: baseResponses([{ assets: null }]),
      }),
    /missing an assets array/u,
  );
});

test("renders readable values and a real pixel texture in both schemes", async () => {
  for (const mode of ["light", "dark"]) {
    const svg = renderBadge("downloads", 1234, mode);
    assert.match(svg, /<title[^>]*>downloads: 1234<\/title>/u);
    const { data, info } = await sharp(Buffer.from(svg))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixel = (x, y) => [
      ...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4),
    ];
    assert.equal(pixel(0, 0)[3], 0, "the rounded corner stays transparent");
    assert.deepEqual(pixel(92, 22), pixel(93, 22), "texture cells stay crisp at native badge size");
    const row = Array.from({ length: 24 }, (_, index) => pixel(90 + index, 22)[0]);
    assert.ok(Math.max(...row) - Math.min(...row) > 8, "dither pixels remain visibly distinct");
    assert.match(renderBadge("release", "v1<&", mode), /v1&lt;&amp;/u);
    const breakdown = renderBadge("downloads", 22, mode, "GitHub 12 + npm 10");
    assert.match(breakdown, /<title[^>]*>downloads: 22 \(GitHub 12 \+ npm 10\)<\/title>/u);
    const followBadge = renderBadge("follow-dev", undefined, mode);
    assert.match(followBadge, /<title[^>]*>follow: X<\/title>/u);
    assert.match(followBadge, /<path d="M18\.901 1\.153/u);
    const { data: followPixels, info: followInfo } = await sharp(Buffer.from(followBadge))
      .raw()
      .toBuffer({ resolveWithObject: true });
    const followPixel = (x, y) => [
      ...followPixels.subarray((y * followInfo.width + x) * 4, (y * followInfo.width + x) * 4 + 4),
    ];
    assert.deepEqual(
      followPixel(5, 15),
      followPixel(5, 14),
      "the outline does not cross the label",
    );
  }
});

test("fails closed when the GHCR page no longer shows a download count", async () => {
  await assert.rejects(
    () =>
      fetchBadgeData("getopenpost/openpost", {
        fetchImpl: async (url) => {
          if (url.includes("/pkgs/container/")) return response("<h3>Total downloads</h3>");
          if (new URL(url).hostname === "api.npmjs.org") return response({ downloads: 0 });
          if (url.endsWith("/openpost")) return response({ stargazers_count: 1 });
          if (url.endsWith("/releases/latest")) return response({ tag_name: "v1.0.0" });
          return response([]);
        },
      }),
    /GHCR package page did not show a valid download count/u,
  );
});

test("counts only messages a locale actually translates", () => {
  const catalogs = new Map([
    ["en", { $schema: "x", a: "Save", b: "Share", c: "Cancel", d: "Done" }],
    ["de", { a: "Speichern", b: "Share", c: " " }],
    ["fr", { a: "Enregistrer", b: "Partager", c: "Annuler", d: "Terminé" }],
  ]);
  const coverage = translationCoverage(catalogs, "en");
  assert.deepEqual(coverage.locales, [
    { locale: "de", translated: 1, total: 4 },
    { locale: "fr", translated: 4, total: 4 },
  ]);
  // 5 of 8 messages is 62.5%, shown as 62% so partial work never reads as done.
  assert.equal(coverage.percent, 62);
  assert.equal(formatTranslations(coverage), "3 languages · 62%");
});
