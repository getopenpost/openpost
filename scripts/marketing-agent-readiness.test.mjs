import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { renderChangelogAtomFeed } from "../apps/marketing/src/lib/changelog-feed.ts";
import { publicContentSignal, renderPublicRobots } from "../apps/marketing/src/lib/robots.ts";
import { structuredDataForMarketingPage } from "../apps/marketing/src/routes/_structured-data.ts";
import { planCatalog } from "../packages/plan-catalog/src/index.ts";
import {
  marketingRouteManifest,
  resolveMarketingSocial,
} from "../packages/social-images/src/index.js";

test("public crawler policy explicitly permits search, AI input, and model training", async () => {
  const robots = renderPublicRobots();
  assert.equal(publicContentSignal, "Content-Signal: search=yes, ai-input=yes, ai-train=yes");
  assert.match(robots, /^User-agent: \*$/m);
  assert.match(
    robots,
    /^User-agent: \*\nContent-Signal: search=yes, ai-input=yes, ai-train=yes\nAllow: \/$/m,
  );
  assert.match(robots, /^Allow: \/$/m);
  assert.match(robots, /^Sitemap: https:\/\/openpo\.st\/sitemap\.xml$/m);
  assert.doesNotMatch(robots, /^Disallow:/m);
  assert.doesNotMatch(robots, /use=reference/u);

  const root = path.resolve(import.meta.dirname, "..");
  for (const [surface, relativeRobots, relativeHeaders] of [
    ["marketing", "apps/marketing/src/lib/robots.ts", "apps/marketing/static/_headers"],
    ["documentation", "apps/docs/public/robots.txt", "apps/docs/public/_headers"],
  ]) {
    const [robotsSource, headers] = await Promise.all([
      readFile(path.join(root, relativeRobots), "utf8"),
      readFile(path.join(root, relativeHeaders), "utf8"),
    ]);
    assert.match(robotsSource, /ai-train=yes/u, `${surface} robots must allow training`);
    assert.doesNotMatch(
      robotsSource,
      /use=reference/u,
      `${surface} must use supported Content Signals fields only`,
    );
    const headerBlocks = new Map();
    let currentPath;
    for (const line of headers.split("\n")) {
      if (line.startsWith("/")) {
        currentPath = line.trim();
        headerBlocks.set(currentPath, []);
      } else if (currentPath && /^\s+\S/u.test(line)) {
        headerBlocks.get(currentPath).push(line.trim());
      }
    }
    assert.ok(
      headerBlocks
        .get("/robots.txt")
        ?.includes("Content-Signal: search=yes, ai-input=yes, ai-train=yes"),
      `${surface} /robots.txt must emit its own response header`,
    );
  }
});

test("structured data joins each page to the product, site, and real operator", () => {
  const about = structuredDataForMarketingPage(resolveMarketingSocial("/about"));
  const graph = about["@graph"];
  const page = graph.find((entry) => entry["@id"] === "https://openpo.st/about#webpage");
  const software = graph.find((entry) => entry["@id"] === "https://openpo.st/#software");
  const source = graph.find((entry) => entry["@id"] === "https://openpo.st/#source");
  const operator = graph.find((entry) => entry["@id"] === "https://openpo.st/#operator");

  assert.equal(page["@type"], "AboutPage");
  assert.deepEqual(page.about, { "@id": "https://openpo.st/#software" });
  assert.equal(software.name, "OpenPost");
  assert.equal(software.operatingSystem, "Web, Android");
  assert.ok(software.sameAs.includes("https://github.com/getopenpost/openpost"));
  assert.ok(software.sameAs.includes("https://glama.ai/mcp/connectors/io.github.rodrgds/openpost"));
  const organization = graph.find((entry) => entry["@id"] === "https://openpo.st/#organization");
  assert.equal(organization["@type"], "Organization");
  assert.equal(organization.name, "OpenPost");
  assert.equal(organization.logo.url, "https://openpo.st/icon.svg");
  assert.ok(organization.logo.width >= 112 && organization.logo.height >= 112);
  assert.deepEqual(organization.founder, { "@id": "https://openpo.st/#operator" });
  assert.deepEqual(software.publisher, { "@id": "https://openpo.st/#organization" });
  assert.deepEqual(software.softwareHelp, {
    "@type": "WebPage",
    url: "https://openpo.st/docs/guides/quickstart",
  });
  assert.deepEqual(software.subjectOf, [
    {
      "@type": "WebPage",
      url: "https://github.com/getopenpost/openpost/blob/main/docs/development/index.md",
    },
    {
      "@type": "WebPage",
      url: "https://openpo.st/docs/automate",
    },
    {
      "@type": "WebPage",
      url: "https://discord.com/invite/u2QwukmY4W",
    },
  ]);
  assert.ok(
    software.subjectOf.every(
      (subject) => typeof subject !== "string" && subject["@type"] === "WebPage",
    ),
    "subjectOf values must be CreativeWork nodes rather than URL strings",
  );
  assert.equal(source.codeRepository, "https://github.com/getopenpost/openpost");
  assert.deepEqual(source.runtimePlatform, ["Web", "Linux", "Android"]);
  assert.equal(operator.name, "Rodrigo Dias");
  assert.equal(operator.homeLocation.address.addressCountry, "PT");
  assert.equal(operator.contactPoint.url, "https://openpo.st/contact");

  const faq = structuredDataForMarketingPage(resolveMarketingSocial("/faq"));
  const faqPage = faq["@graph"].find((entry) => entry["@id"] === "https://openpo.st/faq#webpage");
  assert.equal(faqPage["@type"], "FAQPage");
  assert.ok(faqPage.mainEntity.length >= 7);
  assert.equal(faqPage.mainEntity[0].acceptedAnswer["@type"], "Answer");
});

test("nested pages, guides and pricing carry breadcrumbs, articles and catalogue prices", () => {
  const graphFor = (path) => {
    const data = structuredDataForMarketingPage(resolveMarketingSocial(path));
    // Emitted markup must survive a JSON round trip unchanged.
    assert.deepEqual(JSON.parse(JSON.stringify(data)), data);
    return data["@graph"];
  };
  const typeOf = (graph, type) => graph.find((node) => node["@type"] === type);

  const platform = typeOf(graphFor("/platforms/mastodon"), "BreadcrumbList");
  assert.deepEqual(
    platform.itemListElement.map(({ position, name, item }) => [position, name, item]),
    [
      [1, "Home", "https://openpo.st"],
      [2, "Platforms", "https://openpo.st/platforms"],
      [3, "Mastodon", "https://openpo.st/platforms/mastodon"],
    ],
  );
  assert.ok(typeOf(graphFor("/tools/utm-link-builder"), "BreadcrumbList"));
  assert.equal(typeOf(graphFor("/pricing"), "BreadcrumbList"), undefined);

  const guide = graphFor("/guides/openpost-vs-buffer");
  const article = typeOf(guide, "Article");
  assert.equal(article.headline, "OpenPost vs Buffer: which fits your content workflow?");
  assert.match(article.dateModified, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(typeOf(guide, "BreadcrumbList").itemListElement[1].name, "Guides");

  const software = (path) =>
    graphFor(path).find((node) => node["@id"] === "https://openpo.st/#software");
  const prices = software("/pricing").offers.map((offer) => Number(offer.price));
  assert.deepEqual(prices, [...planCatalog.plans.map((plan) => plan.monthly_price_usd), 0]);
  assert.ok(software("/").offers.length > 0);
  assert.equal(software("/faq").offers, undefined);
});

test("every indexable marketing page has a distinct, search-sized title and description", () => {
  const titles = new Set();
  const descriptions = new Set();
  for (const entry of marketingRouteManifest) {
    assert.ok(
      entry.title.length >= 30 && entry.title.length <= 60,
      `${entry.path} title: ${entry.title}`,
    );
    assert.ok(
      entry.description.length >= 95 && entry.description.length <= 160,
      `${entry.path} description (${entry.description.length}): ${entry.description}`,
    );
    assert.doesNotMatch(`${entry.title} ${entry.description} ${entry.imageAlt}`, /\u2014/u);
    titles.add(entry.title);
    descriptions.add(entry.description);
  }
  assert.equal(titles.size, marketingRouteManifest.length);
  assert.equal(descriptions.size, marketingRouteManifest.length);
});

test("changelog feed contains only dated stable releases and escaped content", () => {
  const feed = renderChangelogAtomFeed(`
## [Unreleased]

### Added

- Work in progress

## [4.1.0] - 2026-08-23

### Added

- API & agent discovery

## [4.0.1] - 2026-08-22

### Fixed

- Release feed
`);

  assert.match(feed, /<updated>2026-08-23T00:00:00Z<\/updated>/u);
  assert.match(feed, /OpenPost v4\.1\.0/u);
  assert.match(feed, /API &amp; agent discovery/u);
  assert.match(feed, /changelog#v4\.0\.1/u);
  assert.doesNotMatch(feed, /Work in progress|Unreleased/u);
  // Feed readers key entries on these IDs; changing them re-notifies every subscriber.
  assert.match(feed, /<id>https:\/\/openpo\.st\/changelog<\/id>/u);
  assert.match(feed, /<link href="https:\/\/openpo\.st\/changelog\.xml" rel="self"/u);
  assert.match(feed, /<id>https:\/\/openpo\.st\/changelog#v4\.1\.0<\/id>/u);
});
