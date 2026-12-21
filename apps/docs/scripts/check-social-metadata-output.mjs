import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseFragment } from "parse5";
import { docsSocialEntries, docsSocialImageUrlForRoute } from "@openpost/social-images";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const docsRoot = path.resolve(scriptDir, "..");
const dist = path.join(docsRoot, "out");
const socialEntryRoutes = new Set(docsSocialEntries.map((entry) => entry.route));
const pngSignature = [0x50, 0x4e, 0x47]; // "PNG"
const concurrency = 32;

async function listHtmlFiles(directory) {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (
      entry.isFile() &&
      entry.name.endsWith(".html") &&
      entry.name !== "404.html" &&
      entry.name !== "_not-found.html"
    ) {
      files.push(path.join(entry.parentPath, entry.name));
    }
  }
  files.sort();
  return files;
}

async function checkPngHeader(imageFile) {
  try {
    const header = await Bun.file(imageFile).slice(0, 24).bytes();
    if (
      header.length < 24 ||
      header[1] !== pngSignature[0] ||
      header[2] !== pngSignature[1] ||
      header[3] !== pngSignature[2]
    ) {
      return "not-png";
    }
    const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
    if (view.getUint32(16) !== 1200 || view.getUint32(20) !== 630) {
      return "bad-dimensions";
    }
    return "ok";
  } catch {
    return "missing";
  }
}

function hasNoindexMeta(headHTML) {
  if (!/noindex/iu.test(headHTML)) return false;
  const head = parseFragment(headHTML);
  return head.childNodes.some((node) => {
    if (node.tagName !== "meta") return false;
    const name = node.attrs.find((attribute) => attribute.name === "name")?.value.toLowerCase();
    const content = node.attrs
      .find((attribute) => attribute.name === "content")
      ?.value.toLowerCase();
    return name === "robots" && content?.split(/[,\s]+/u).includes("noindex");
  });
}

function extractHeadHTML(html) {
  const openStart = html.indexOf("<head");
  if (openStart !== -1) {
    const openEnd = html.indexOf(">", openStart + 5);
    const closeStart = openEnd !== -1 ? html.indexOf("</head>", openEnd + 1) : -1;
    if (openEnd !== -1 && closeStart !== -1) {
      const nextChar = html.charCodeAt(openStart + 5);
      if (
        nextChar === 62 ||
        nextChar === 32 ||
        nextChar === 9 ||
        nextChar === 10 ||
        nextChar === 13
      ) {
        return html.slice(openEnd + 1, closeStart);
      }
    }
  }
  return html.match(/<head(?:\s[^>]*)?>([\s\S]*?)<\/head>/iu)?.[1] ?? "";
}

async function checkHtmlPage(file) {
  const pageProblems = [];
  const outputPath = path.relative(dist, file).split(path.sep).join("/");
  const route =
    outputPath === "index.html" ? "/" : `/${outputPath.replace(/(?:\/index)?\.html$/, "")}`;
  const imageUrl = docsSocialImageUrlForRoute(route);
  const imagePath = new URL(imageUrl).pathname.replace(/^\/docs\//u, "");
  const imageFile = path.join(dist, imagePath);

  const [html, pngStatus] = await Promise.all([readFile(file, "utf8"), checkPngHeader(imageFile)]);
  const headHTML = extractHeadHTML(html);
  const documentTitle =
    headHTML.match(/<title>([^<]+) \| OpenPost Docs<\/title>/u)?.[1] ??
    html.match(/<title>([^<]+) \| OpenPost Docs<\/title>/u)?.[1];
  if (hasNoindexMeta(headHTML)) {
    if (!documentTitle && !socialEntryRoutes.has(route)) {
      return { checked: false, imageUrl: null, problems: pageProblems };
    }
    pageProblems.push(`${outputPath}: a catalogue page must remain indexable`);
  }

  const openGraphTitle =
    headHTML.match(/property="og:title" content="([^"]+)"/u)?.[1] ??
    html.match(/property="og:title" content="([^"]+)"/u)?.[1];
  if (!documentTitle || openGraphTitle !== documentTitle) {
    pageProblems.push(`${outputPath}: Open Graph title does not match the page title`);
  } else if (openGraphTitle.length > 80) {
    pageProblems.push(`${outputPath}: Open Graph title exceeds 80 characters`);
  }
  for (const expected of [
    'property="og:site_name" content="OpenPost Docs"',
    'property="og:image:type" content="image/png"',
    'property="og:image:width" content="1200"',
    'property="og:image:height" content="630"',
    'name="twitter:card" content="summary_large_image"',
    'name="twitter:image:alt"',
    imageUrl,
  ]) {
    if (!html.includes(expected)) pageProblems.push(`${outputPath}: missing ${expected}`);
  }
  const firstOgImage = html.indexOf('property="og:image"');
  if (firstOgImage === -1 || html.indexOf('property="og:image"', firstOgImage + 19) !== -1) {
    pageProblems.push(`${outputPath}: expected exactly one og:image tag`);
  }
  if (html.includes("https://openpo.st/og?")) {
    pageProblems.push(`${outputPath}: still references the retired social image renderer`);
  }

  if (pngStatus === "not-png") {
    pageProblems.push(`${outputPath}: social image is not a PNG`);
  } else if (pngStatus === "bad-dimensions") {
    pageProblems.push(`${outputPath}: social image is not 1200x630`);
  } else if (pngStatus === "missing") {
    pageProblems.push(`${outputPath}: missing social image at ${path.relative(dist, imageFile)}`);
  }

  return { checked: true, imageUrl, problems: pageProblems };
}

const [files, ogEntries, redirects] = await Promise.all([
  listHtmlFiles(dist),
  readdir(path.join(dist, "og")),
  readFile(path.join(dist, "_redirects"), "utf8"),
]);

const results = new Array(files.length);
let nextIndex = 0;
await Promise.all(
  Array.from({ length: Math.min(concurrency, files.length) }, async () => {
    while (nextIndex < files.length) {
      const index = nextIndex++;
      results[index] = await checkHtmlPage(files[index]);
    }
  }),
);

const problems = [];
const imageUrls = new Set();
let checkedPages = 0;
for (const result of results) {
  if (result.problems.length) problems.push(...result.problems);
  if (result.checked) {
    checkedPages += 1;
    imageUrls.add(result.imageUrl);
  }
}

if (imageUrls.size !== checkedPages) {
  problems.push("docs routes do not have unique social image URLs");
}
const generatedImages = ogEntries.filter((file) => file.endsWith(".png"));
if (generatedImages.length !== checkedPages) {
  problems.push(`expected ${checkedPages} generated images, found ${generatedImages.length}`);
}
if (!/^\/assets\/brand\/og-docs\.png \/og\/home\.png 302$/mu.test(redirects)) {
  problems.push("legacy docs social image does not redirect to the generated home card");
}

if (problems.length) {
  console.error(
    `Docs social metadata check failed:\n${problems.map((item) => `- ${item}`).join("\n")}`,
  );
  process.exit(1);
}

console.log(`Checked social metadata for ${checkedPages} docs routes.`);
