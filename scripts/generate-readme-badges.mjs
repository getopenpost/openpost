import { readFileSync } from "node:fs";
import cli from "../packages/cli/package.json" with { type: "json" };
import n8n from "../packages/n8n-nodes-openpost/package.json" with { type: "json" };
import sdk from "../packages/sdk/package.json" with { type: "json" };
import { escapeXML, writeSvgs } from "./readme-svg.mjs";
import { ditherThreshold } from "../packages/dither/src/paint.ts";

const DEFAULT_REPOSITORY = "getopenpost/openpost";
const NPM_PACKAGES = [sdk.name, cli.name, n8n.name];
// The npm downloads API only serves explicit ranges, so start at the registry
// epoch and let the API clamp to each package's first published day. One point
// call per package returns its all-time total.
const NPM_DOWNLOADS_SINCE = "2015-01-01";
const COLORS = {
  downloads: {
    light: ["#dff4e4", "#9ed9ad", "#173d24", "#102117"],
    dark: ["#183022", "#72d18d", "#e7f8eb", "#102117"],
  },
  release: {
    light: ["#ffe5d0", "#f3b77f", "#4c210d", "#2a160b"],
    dark: ["#3b2416", "#ffad66", "#fff0e2", "#2a160b"],
  },
  license: {
    light: ["#e0ebff", "#a9c5fa", "#163052", "#101d31"],
    dark: ["#1e2d4d", "#8fb8ff", "#e7f2ff", "#101d31"],
  },
  sdk: {
    light: ["#eee3ff", "#cfb3fc", "#3c225c", "#250f3f"],
    dark: ["#34254a", "#c5a5f8", "#f7eaff", "#250f3f"],
  },
  cli: {
    light: ["#d9f4f3", "#94dfd8", "#134441", "#0c2d2b"],
    dark: ["#123a39", "#72d3ca", "#d9faf7", "#0c2d2b"],
  },
  n8n: {
    light: ["#ffe4e9", "#ffafbe", "#661934", "#411022"],
    dark: ["#492130", "#ff95aa", "#ffe4eb", "#411022"],
  },
  stars: {
    light: ["#fff1bc", "#ffd45c", "#382600", "#201500"],
    dark: ["#3c3214", "#ffd45c", "#fff7d6", "#211900"],
  },
};
// Label, chip width, light fill, dark fill, and ink. Go's mark is the full wordmark.
const STACK = {
  svelte: ["SvelteKit", 94, "#ffddd0", "#ff996e", "#6a2408"],
  typescript: ["TypeScript", 104, "#d9eaff", "#94c4ff", "#133562"],
  go: ["Go", 57, "#c5f3fc", "#63d9ef", "#073946"],
  postgresql: ["PostgreSQL", 111, "#d9e5f4", "#aeccec", "#163451"],
  expo: ["Expo", 71, "#e4e0ff", "#bcb2ff", "#292055"],
  bun: ["Bun", 64, "#f7e9db", "#f5d2af", "#452b1d"],
};
const BADGE_NAMES = [...Object.keys(COLORS), ...Object.keys(STACK)];

function usage() {
  return "usage: bun scripts/generate-readme-badges.mjs [--repo owner/name] [--output-dir assets/badges]";
}

export function parseArguments(argv) {
  const options = {
    repository: DEFAULT_REPOSITORY,
    outputDir: "assets/badges",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--repo") {
      options.repository = argv[++index];
    } else if (argument === "--output-dir") {
      options.outputDir = argv[++index];
    } else if (argument === "--help") {
      console.log(usage());
      return null;
    } else {
      throw new Error(`Unknown argument: ${argument}\n${usage()}`);
    }
  }
  if (!/^[^/]+\/[^/]+$/.test(options.repository))
    throw new Error(`Invalid repository: ${options.repository}`);
  if (!options.outputDir) throw new Error("Output directory cannot be empty");
  return options;
}

function githubHeaders(token) {
  return {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

async function githubJSON(url, token, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    headers: githubHeaders(token),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`GitHub API request failed (${response.status})`);
  return response.json();
}

function npmDownloadsUrl(packageName, end) {
  return `https://api.npmjs.org/downloads/point/${NPM_DOWNLOADS_SINCE}:${end}/${encodeURIComponent(packageName)}`;
}

async function npmJSON(url, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    signal: AbortSignal.timeout(30_000),
  });
  // A published package 404s here until the registry indexes its stats, which
  // means zero recorded downloads rather than a failure.
  if (response.status === 404) return { downloads: 0 };
  if (!response.ok) throw new Error(`npm downloads API request failed (${response.status})`);
  const body = await response.json();
  if (!Number.isSafeInteger(body?.downloads) || body.downloads < 0) {
    throw new Error("npm downloads API returned an invalid download count");
  }
  return body;
}

// GHCR has no API for pull counts; the package page carries the exact total
// in the title of its "Total downloads" figure.
const GHCR_TOTAL_PATTERN = /Total downloads<\/span>\s*<h3 title="(\d+)"/u;

async function fetchDockerPulls(repository, fetchImpl = fetch) {
  const [owner, name] = repository.split("/");
  const url = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pkgs/container/${encodeURIComponent(name.toLowerCase())}`;
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`GHCR package page request failed (${response.status})`);
  const match = GHCR_TOTAL_PATTERN.exec(await response.text());
  const pulls = match ? Number(match[1]) : Number.NaN;
  if (!Number.isSafeInteger(pulls) || pulls < 0) {
    throw new Error("GHCR package page did not show a valid download count");
  }
  return pulls;
}

export async function fetchBadgeData(
  repository,
  { token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN, fetchImpl = fetch } = {},
) {
  const encodedRepository = repository.split("/").map(encodeURIComponent).join("/");
  const base = `https://api.github.com/repos/${encodedRepository}`;
  const [repo, release, npmTotals, dockerDownloads] = await Promise.all([
    githubJSON(base, token, fetchImpl),
    githubJSON(`${base}/releases/latest`, token, fetchImpl),
    fetchNpmDownloads(fetchImpl),
    fetchDockerPulls(repository, fetchImpl),
  ]);

  let downloads = 0;
  for (let page = 1; ; page += 1) {
    const releases = await githubJSON(
      `${base}/releases?per_page=100&page=${page}`,
      token,
      fetchImpl,
    );
    if (!Array.isArray(releases)) throw new Error("GitHub releases response was not an array");
    for (const item of releases) {
      if (!item || !Array.isArray(item.assets))
        throw new Error("GitHub release was missing an assets array");
      if (item.draft) continue;
      for (const asset of item.assets) {
        if (!asset || typeof asset !== "object")
          throw new Error("GitHub returned an invalid release asset");
        if (!Number.isSafeInteger(asset.download_count) || asset.download_count < 0) {
          throw new Error("GitHub returned an invalid release download count");
        }
        downloads += asset.download_count;
        if (!Number.isSafeInteger(downloads))
          throw new Error("GitHub release downloads exceeded the safe integer limit");
      }
    }
    if (releases.length < 100) break;
  }

  if (!Number.isSafeInteger(repo.stargazers_count) || repo.stargazers_count < 0) {
    throw new Error("GitHub returned an invalid star count");
  }
  if (typeof release.tag_name !== "string" || !release.tag_name) {
    throw new Error("GitHub returned an invalid latest release");
  }
  const githubDownloads = downloads;
  let npmDownloads = 0;
  for (const total of npmTotals) {
    npmDownloads += total;
    if (!Number.isSafeInteger(npmDownloads))
      throw new Error("npm downloads exceeded the safe integer limit");
  }
  const totalDownloads = githubDownloads + npmDownloads + dockerDownloads;
  if (!Number.isSafeInteger(totalDownloads))
    throw new Error("Downloads exceeded the safe integer limit");
  return {
    downloads: totalDownloads,
    downloadsGithub: githubDownloads,
    downloadsNpm: npmDownloads,
    downloadsDocker: dockerDownloads,
    release: release.tag_name,
    stars: repo.stargazers_count,
  };
}

async function fetchNpmDownloads(fetchImpl = fetch) {
  const end = new Date().toISOString().slice(0, 10);
  const bodies = await Promise.all(
    NPM_PACKAGES.map((packageName) => npmJSON(npmDownloadsUrl(packageName, end), fetchImpl)),
  );
  return bodies.map((body) => body.downloads);
}

function textWidth(value) {
  return Math.max(28, [...String(value)].length * 7.2 + 16);
}

function ditherPattern() {
  const cell = 2;
  const rects = [];
  for (let row = 0; row < 14; row += 1) {
    for (let column = 0; column < 4; column += 1) {
      const density = row / 13;
      const lit = ditherThreshold(column, row) < density;
      const alpha = (0.08 + density * 0.42) * (lit ? 1 : 0.25);
      rects.push(
        `<rect x="${column * cell}" y="${row * cell}" width="${cell}" height="${cell}" fill="#fff" fill-opacity="${alpha.toFixed(3)}"/>`,
      );
    }
  }
  return `<pattern id="dither" width="8" height="28" patternUnits="userSpaceOnUse">${rects.join("")}</pattern>`;
}

function renderStackBadge(kind, mode) {
  const [name, width, light, dark, ink] = STACK[kind];
  const wordmark = kind === "go";
  const size = wordmark ? width - 16 : 18;
  const icon = readFileSync(new URL(`../assets/logos/${kind}.svg`, import.meta.url), "utf8")
    .trim()
    .replace(
      "<svg ",
      `<svg x="8" y="${(28 - size) / 2}" width="${size}" height="${size}" fill="${ink}" `,
    );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="28" viewBox="0 0 ${width} 28" role="img" aria-label="${name}">
  <defs>${ditherPattern()}</defs>
  <rect width="${width}" height="28" rx="6" fill="${mode === "dark" ? dark : light}"/>
  <rect x=".5" y=".5" width="${width - 1}" height="27" rx="5.5" fill="url(#dither)" stroke="${ink}" stroke-opacity=".15"/>
  ${icon}${wordmark ? "" : `<text x="32" y="14" fill="${ink}" font-family="Geist,Arial,sans-serif" font-size="12" font-weight="700" dominant-baseline="middle">${name}</text>`}
</svg>`;
}

export function renderBadge(kind, value, mode, detail) {
  if (!BADGE_NAMES.includes(kind)) throw new Error(`Unknown badge: ${kind}`);
  if (Object.hasOwn(STACK, kind)) return renderStackBadge(kind, mode);
  const displayValue = String(value);
  const suffix = detail ? ` (${detail})` : "";
  const titleValue = displayValue + suffix;
  const description = `OpenPost ${kind} badge${suffix}`;
  const labelWidth = textWidth(kind);
  const valueWidth = textWidth(displayValue);
  const width = labelWidth + valueWidth;
  const palette = COLORS[kind][mode];
  if (!palette) throw new Error(`Unknown ${kind} value: ${displayValue}`);
  const [labelBackground, valueBackground, labelInk, valueInk] = palette;
  const valueX = labelWidth;
  const valueMarkup = `<text x="${valueX + valueWidth / 2}" y="14" fill="${valueInk}" font-family="Geist,Arial,sans-serif" font-size="12" font-weight="700" text-anchor="middle" dominant-baseline="middle">${escapeXML(displayValue)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width)}" height="28" viewBox="0 0 ${Math.ceil(width)} 28" role="img" aria-labelledby="title desc" shape-rendering="crispEdges"><title id="title">${escapeXML(kind)}: ${escapeXML(titleValue)}</title><desc id="desc">${escapeXML(description)}</desc><defs><clipPath id="badge-clip"><rect width="${Math.ceil(width)}" height="28" rx="6"/></clipPath>${ditherPattern()}</defs><g clip-path="url(#badge-clip)"><rect width="${Math.ceil(width)}" height="28" fill="${labelBackground}"/><rect x="${valueX}" width="${valueWidth}" height="28" fill="${valueBackground}"/><rect x="${valueX}" width="${valueWidth}" height="28" fill="url(#dither)"/></g><rect x='0.5' y='0.5' width='${Math.ceil(width) - 1}' height='27' rx='5.5' fill='none' stroke='#000' stroke-opacity='0.12'/><g fill="${labelInk}" font-family="Geist,Arial,sans-serif" font-size="12" font-weight="600" dominant-baseline="middle"><text x="8" y="14">${escapeXML(kind)}</text></g>${valueMarkup}</svg>`;
}

if (import.meta.main) {
  try {
    const options = parseArguments(process.argv.slice(2));
    if (!options) process.exit(0);
    const data = {
      ...(await fetchBadgeData(options.repository)),
      license: "AGPL-3.0",
      sdk: "v" + sdk.version,
      cli: "v" + cli.version,
      n8n: "v" + n8n.version,
    };
    const downloads = [data.downloadsGithub, data.downloadsNpm, data.downloadsDocker].every(
      Number.isSafeInteger,
    )
      ? `GitHub ${data.downloadsGithub} + npm ${data.downloadsNpm} + Docker ${data.downloadsDocker}`
      : undefined;
    const count = await writeSvgs(options.outputDir, BADGE_NAMES, (kind, mode) =>
      renderBadge(kind, data[kind], mode, kind === "downloads" ? downloads : undefined),
    );
    console.log(`Updated ${count} README badges for ${options.repository}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
