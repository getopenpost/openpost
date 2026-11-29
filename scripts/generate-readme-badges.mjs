import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ditherThreshold } from "../packages/dither/src/paint.ts";
import { readCatalogs, translationCoverage } from "./translation-coverage.mjs";

const DEFAULT_REPOSITORY = "getopenpost/openpost";
const BADGE_NAMES = ["downloads", "release", "stars", "translations", "follow-dev"];
const NPM_PACKAGES = ["@getopenpost/sdk", "@getopenpost/cli", "@getopenpost/n8n-nodes-openpost"];
// The npm downloads API only serves explicit ranges, so start at the registry
// epoch and let the API clamp to each package's first published day. One point
// call per package returns its all-time total.
const NPM_DOWNLOADS_SINCE = "2015-01-01";
const X_LOGO_PATH =
  "M18.901 1.153h3.68l-8.04 9.19L24 22.847h-7.406l-5.8-7.584-6.64 7.584H.47l8.6-9.83L0 1.154h7.594l5.24 6.932Zm-1.291 19.492h2.04L6.486 3.24H4.298Z";

const COLORS = {
  downloads: {
    light: ["#dff4e4", "#9ed9ad", "#173d24", "#102117"],
    dark: ["#183022", "#72d18d", "#e7f8eb", "#102117"],
  },
  release: {
    light: ["#ffe5d0", "#f3b77f", "#4c210d", "#2a160b"],
    dark: ["#3b2416", "#ffad66", "#fff0e2", "#2a160b"],
  },
  stars: {
    light: ["#fff1bc", "#ffd45c", "#382600", "#201500"],
    dark: ["#3c3214", "#ffd45c", "#fff7d6", "#211900"],
  },
  translations: {
    light: ["#e2e9ff", "#a9bdf5", "#16244a", "#0e1631"],
    dark: ["#1b2440", "#86a5f7", "#e8eeff", "#0e1631"],
  },
  "follow-dev": {
    light: ["#e8e8e8", "#d0d0d0", "#242424", "#111111"],
    dark: ["#292929", "#e8e8e8", "#f4f4f4", "#111111"],
  },
};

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

function escapeXML(value) {
  return String(value).replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[character],
  );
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

export function formatTranslations({ languages, percent }) {
  return `${languages} languages · ${percent}%`;
}

export function renderBadge(kind, value, mode, detail) {
  if (!BADGE_NAMES.includes(kind)) throw new Error(`Unknown badge: ${kind}`);
  const isFollowBadge = kind === "follow-dev";
  const label = isFollowBadge ? "follow" : kind;
  const displayValue = isFollowBadge ? "X" : String(value);
  const titleValue =
    typeof detail === "string" && detail && !isFollowBadge
      ? `${displayValue} (${detail})`
      : displayValue;
  const description =
    typeof detail === "string" && detail && !isFollowBadge
      ? `OpenPost ${label} badge (${detail})`
      : `OpenPost ${label} badge`;
  const labelWidth = textWidth(label);
  const valueWidth = isFollowBadge ? 28 : textWidth(displayValue);
  const width = labelWidth + valueWidth;
  const palette = COLORS[kind][mode];
  if (!palette) throw new Error(`Unknown ${kind} value: ${displayValue}`);
  const [labelBackground, valueBackground, labelInk, valueInk] = palette;
  const valueX = labelWidth;
  const valueMarkup = isFollowBadge
    ? `<path d="${X_LOGO_PATH}" transform="translate(${valueX + 5} 5) scale(0.75)" fill="${valueInk}"/>`
    : `<text x="${valueX + valueWidth / 2}" y="14" fill="${valueInk}" font-family="Geist,Arial,sans-serif" font-size="12" font-weight="700" text-anchor="middle" dominant-baseline="middle">${escapeXML(displayValue)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.ceil(width)}" height="28" viewBox="0 0 ${Math.ceil(width)} 28" role="img" aria-labelledby="title desc" shape-rendering="crispEdges"><title id="title">${escapeXML(label)}: ${escapeXML(titleValue)}</title><desc id="desc">${escapeXML(description)}</desc><defs><clipPath id="badge-clip"><rect width="${Math.ceil(width)}" height="28" rx="6"/></clipPath>${ditherPattern()}</defs><g clip-path="url(#badge-clip)"><rect width="${Math.ceil(width)}" height="28" fill="${labelBackground}"/><rect x="${valueX}" width="${valueWidth}" height="28" fill="${valueBackground}"/><rect x="${valueX}" width="${valueWidth}" height="28" fill="url(#dither)"/></g><rect x='0.5' y='0.5' width='${Math.ceil(width) - 1}' height='27' rx='5.5' fill='none' stroke='#000' stroke-opacity='0.12'/><g fill="${labelInk}" font-family="Geist,Arial,sans-serif" font-size="12" font-weight="600" dominant-baseline="middle"><text x="8" y="14">${escapeXML(label)}</text></g>${valueMarkup}</svg>`;
}

async function writeBadges(data, outputDir) {
  const destination = resolve(outputDir);
  const files = [];
  const detailFor = (kind) =>
    kind === "downloads" &&
    Number.isSafeInteger(data.downloadsGithub) &&
    Number.isSafeInteger(data.downloadsNpm) &&
    Number.isSafeInteger(data.downloadsDocker)
      ? `GitHub ${data.downloadsGithub} + npm ${data.downloadsNpm} + Docker ${data.downloadsDocker}`
      : undefined;
  for (const kind of BADGE_NAMES) {
    for (const mode of ["light", "dark"]) {
      files.push({
        path: `${destination}/${kind}-${mode}.svg`,
        content: renderBadge(kind, data[kind], mode, detailFor(kind)),
      });
    }
  }
  await mkdir(destination, { recursive: true });
  await Promise.all(files.map(({ path, content }) => writeFile(path, `${content}\n`, "utf8")));
  return files.map(({ path }) => path);
}

if (import.meta.main) {
  try {
    const options = parseArguments(process.argv.slice(2));
    if (!options) process.exit(0);
    const { baseLocale, catalogs } = await readCatalogs(
      resolve(dirname(fileURLToPath(import.meta.url)), ".."),
    );
    const data = {
      ...(await fetchBadgeData(options.repository)),
      translations: formatTranslations(translationCoverage(catalogs, baseLocale)),
    };
    await writeBadges(data, options.outputDir);
    console.log(`Updated ${BADGE_NAMES.length * 2} README badges for ${options.repository}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
