import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, cp, link, lstat, mkdir, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const immutableFrontendAssetDirectories = ["image-editor-models"];

const linkFallbackCodes = new Set(["EACCES", "EMLINK", "ENOSYS", "ENOTSUP", "EPERM", "EXDEV"]);
const validatedFileDigests = new Set();

async function runWithConcurrency(items, concurrency, fn) {
  if (items.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: workerCount }, worker));
}

async function copyFileWithReflink(sourcePath, destinationPath) {
  try {
    await copyFile(sourcePath, destinationPath, constants.COPYFILE_FICLONE);
  } catch (error) {
    if (error?.code === "EEXIST") {
      await rm(destinationPath, { force: true });
      await copyFile(sourcePath, destinationPath, constants.COPYFILE_FICLONE);
      return;
    }
    throw error;
  }
}

async function pathExists(pathname) {
  try {
    await lstat(pathname);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function assertRelativeAssetPath(pathname, label) {
  const normalized = path.posix.normalize(pathname);
  if (
    !pathname ||
    normalized !== pathname ||
    path.posix.isAbsolute(pathname) ||
    pathname === ".." ||
    pathname.startsWith("../")
  ) {
    throw new Error(`Invalid ${label} path: ${pathname}`);
  }
  return pathname.split("/").join(path.sep);
}

async function readJson(pathname) {
  try {
    return JSON.parse(await readFile(pathname, "utf8"));
  } catch (error) {
    throw new Error(`Invalid immutable frontend asset manifest: ${pathname}`, { cause: error });
  }
}

async function expectedImmutableFrontendAssets(sourceRoot) {
  const expected = new Map();
  const add = (directory, relativePath, size, sha256 = null) => {
    const pathname = path.join(directory, assertRelativeAssetPath(relativePath, "immutable asset"));
    if (size !== null && (!Number.isSafeInteger(size) || size <= 0)) {
      throw new Error(`Invalid immutable frontend asset size for ${pathname}`);
    }
    if (sha256 !== null && !/^[0-9a-f]{64}$/u.test(sha256)) {
      throw new Error(`Invalid immutable frontend asset digest for ${pathname}`);
    }
    const contract = JSON.stringify({ size, sha256 });
    if (expected.has(pathname) && expected.get(pathname) !== contract) {
      throw new Error(`Conflicting immutable frontend asset sizes for ${pathname}`);
    }
    expected.set(pathname, contract);
  };

  const imageDirectory = "image-editor-models";
  const imageManifest = await readJson(path.join(sourceRoot, imageDirectory, "resources.json"));
  const imageBundleManifest = await readJson(
    path.join(sourceRoot, imageDirectory, "bundle-manifest.json"),
  );
  add(imageDirectory, "resources.json", null);
  add(imageDirectory, "bundle-manifest.json", null);
  if (
    !Array.isArray(imageBundleManifest.resources) ||
    imageBundleManifest.resources.length === 0 ||
    new Set(imageBundleManifest.resources).size !== imageBundleManifest.resources.length
  ) {
    throw new Error("The image editor bundle manifest has no unique resources");
  }
  for (const resourceName of imageBundleManifest.resources) {
    const resource = imageManifest[resourceName];
    if (!Array.isArray(resource?.chunks) || resource.chunks.length === 0) {
      throw new Error(`Missing required image editor resource: ${resourceName}`);
    }
    for (const chunk of resource.chunks) {
      const [start, end] = chunk.offsets ?? [];
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end <= start) {
        throw new Error(`Invalid image editor resource chunk: ${resourceName}`);
      }
      add(imageDirectory, chunk.name, end - start, chunk.hash ?? chunk.name);
    }
  }

  return expected;
}

async function sha256File(pathname) {
  const hash = createHash("sha256");
  hash.update(await readFile(pathname));
  return hash.digest("hex");
}

function shouldCopyFrontendPath(sourceDirectory, pathname) {
  const relative = path.relative(path.resolve(sourceDirectory), path.resolve(pathname));
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === "..") return true;
  const [topLevelDirectory] = relative.split(path.sep);
  return !immutableFrontendAssetDirectories.includes(topLevelDirectory);
}

async function collectFilteredFrontendTree(sourceRoot, currentDirectory = sourceRoot) {
  const entries = await readdir(currentDirectory, { withFileTypes: true });
  const directories = [];
  const files = [];
  const other = [];
  for (const entry of entries) {
    const sourcePath = path.join(currentDirectory, entry.name);
    if (!shouldCopyFrontendPath(sourceRoot, sourcePath)) continue;
    const relativePath = path.relative(sourceRoot, sourcePath);
    if (entry.isDirectory()) {
      directories.push(relativePath);
      const nested = await collectFilteredFrontendTree(sourceRoot, sourcePath);
      directories.push(...nested.directories);
      files.push(...nested.files);
      other.push(...nested.other);
    } else if (entry.isFile()) {
      files.push(relativePath);
    } else {
      other.push(relativePath);
    }
  }
  return { directories, files, other };
}

export async function copyFrontendWithoutImmutableAssets({ sourceDirectory, outputDirectory }) {
  const sourceRoot = path.resolve(sourceDirectory);
  const outputRoot = path.resolve(outputDirectory);
  await mkdir(outputRoot, { recursive: true });
  const { directories, files, other } = await collectFilteredFrontendTree(sourceRoot);
  await runWithConcurrency(directories, 32, async (relativePath) => {
    await mkdir(path.join(outputRoot, relativePath), { recursive: true });
  });
  await runWithConcurrency(files, 32, async (relativePath) => {
    await copyFileWithReflink(
      path.join(sourceRoot, relativePath),
      path.join(outputRoot, relativePath),
    );
  });
  for (const relativePath of other) {
    await cp(path.join(sourceRoot, relativePath), path.join(outputRoot, relativePath), {
      recursive: true,
      force: true,
      preserveTimestamps: false,
    });
  }
}

export async function linkFrontendWithoutImmutableAssets({ sourceDirectory, outputDirectory }) {
  const sourceRoot = path.resolve(sourceDirectory);
  const outputRoot = path.resolve(outputDirectory);
  await mkdir(outputRoot, { recursive: true });
  const { directories, files, other } = await collectFilteredFrontendTree(sourceRoot);
  await runWithConcurrency(directories, 32, async (relativePath) => {
    await mkdir(path.join(outputRoot, relativePath), { recursive: true });
  });
  await runWithConcurrency(files, 32, async (relativePath) => {
    const sourcePath = path.join(sourceRoot, relativePath);
    const destinationPath = path.join(outputRoot, relativePath);
    try {
      await link(sourcePath, destinationPath);
    } catch (error) {
      if (!linkFallbackCodes.has(error?.code)) throw error;
      await copyFileWithReflink(sourcePath, destinationPath);
    }
  });
  for (const relativePath of other) {
    await cp(path.join(sourceRoot, relativePath), path.join(outputRoot, relativePath), {
      recursive: true,
      force: true,
      preserveTimestamps: false,
    });
  }
}

export async function validateImmutableFrontendAssets(sourceDirectory) {
  const sourceRoot = path.resolve(sourceDirectory);
  for (const directory of immutableFrontendAssetDirectories) {
    const source = path.join(sourceRoot, directory);
    if (!(await pathExists(source))) {
      throw new Error(`Missing canonical immutable frontend asset directory: ${source}`);
    }
  }
  const expectedEntries = [...(await expectedImmutableFrontendAssets(sourceRoot)).entries()];
  const concurrency = Math.max(1, Math.min(os.availableParallelism(), 8));
  await runWithConcurrency(
    expectedEntries,
    concurrency,
    async ([relativePath, serializedContract]) => {
      const { size: expectedSize, sha256 } = JSON.parse(serializedContract);
      const pathname = path.join(sourceRoot, relativePath);
      let file;
      try {
        file = await lstat(pathname);
      } catch (error) {
        if (error?.code === "ENOENT") {
          throw new Error(`Missing canonical immutable frontend asset: ${pathname}`);
        }
        throw error;
      }
      if (!file.isFile() || (expectedSize !== null && file.size !== expectedSize)) {
        throw new Error(`Invalid canonical immutable frontend asset: ${pathname}`);
      }
      if (sha256 !== null) {
        const validationKey = [
          file.dev,
          file.ino,
          file.size,
          file.mtimeMs,
          file.ctimeMs,
          sha256,
        ].join(":");
        if (!validatedFileDigests.has(validationKey)) {
          if ((await sha256File(pathname)) !== sha256) {
            throw new Error(`Invalid canonical immutable frontend asset digest: ${pathname}`);
          }
          validatedFileDigests.add(validationKey);
        }
      }
    },
  );
}

async function linkTree(source, destination) {
  await mkdir(destination, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true });
  await Promise.all(
    entries.map(async (entry) => {
      const sourcePath = path.join(source, entry.name);
      const destinationPath = path.join(destination, entry.name);
      if (entry.isDirectory()) {
        await linkTree(sourcePath, destinationPath);
        return;
      }
      if (!entry.isFile()) {
        throw new Error(`Immutable frontend assets contain an unsupported entry: ${sourcePath}`);
      }
      try {
        await link(sourcePath, destinationPath);
      } catch (error) {
        if (!linkFallbackCodes.has(error?.code)) throw error;
        await copyFileWithReflink(sourcePath, destinationPath);
      }
    }),
  );
}

export async function materializeImmutableFrontendAssets({ sourceDirectory, outputDirectory }) {
  const sourceRoot = path.resolve(sourceDirectory);
  const outputRoot = path.resolve(outputDirectory);
  if (sourceRoot === outputRoot) {
    throw new Error(`Immutable frontend asset source and output must differ: ${sourceRoot}`);
  }

  await validateImmutableFrontendAssets(sourceRoot);

  for (const directory of immutableFrontendAssetDirectories) {
    const source = path.join(sourceRoot, directory);
    const destination = path.join(outputRoot, directory);
    await rm(destination, { recursive: true, force: true });
    await linkTree(source, destination);
  }
}

export function frontendAssetOutputDirectories(surface, root = repositoryRoot) {
  if (surface === "web") {
    return [
      path.join(root, "apps/web/.svelte-kit/output/client"),
      path.join(root, "apps/web/build"),
    ];
  }
  if (surface === "marketing") return [path.join(root, "apps/marketing/dist")];
  throw new Error(`Unsupported immutable frontend asset surface: ${surface}`);
}

export async function materializeFrontendSurfaceAssets(surface, root = repositoryRoot) {
  const sourceDirectory = path.join(root, "apps/web/static");
  for (const outputDirectory of frontendAssetOutputDirectories(surface, root)) {
    await materializeImmutableFrontendAssets({ sourceDirectory, outputDirectory });
  }
}

if (import.meta.main) {
  const [surface, ...rest] = process.argv.slice(2);
  if (!surface || rest.length > 0) {
    throw new Error("Usage: bun scripts/immutable-frontend-assets.mjs <web|marketing>");
  }
  await materializeFrontendSurfaceAssets(surface);
}
