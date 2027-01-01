import { formatSource } from "./bun-fmt.mjs";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";

const output = new URL("../apps/web/src/lib/sign-out-storage.generated.json", import.meta.url);

const kept = new Set([
  "preference",
  "cleanup_pending",
  "public_files",
  "local_work",
  "only_copy",
  "server_cookie",
  "analytics",
]);

function signOutStorage(entries) {
  const keys = () => ({ exact: [], prefix: [] });
  const result = {
    localStorage: keys(),
    sessionStorage: keys(),
    databases: [],
    stores: [],
    directories: [],
    caches: [],
  };
  for (const entry of entries) {
    const { technology, identifier, identifier_kind, database, directory, sign_out } = entry;
    const label = entry.id ?? identifier;
    if (!identifier || !["exact", "prefix"].includes(identifier_kind))
      throw new Error(`Invalid browser storage identifier for ${label}`);
    if (database || directory) {
      const parent = entries.find(
        (item) =>
          item.technology === technology &&
          item.identifier === (database ?? directory) &&
          item.identifier_kind === "exact",
      );
      if (!parent || (parent.sign_out === "remove" && sign_out !== "remove"))
        throw new Error(`Missing or conflicting sign_out parent for ${label}`);
      if (parent.sign_out === "remove") continue;
    }
    if (kept.has(sign_out)) continue;
    if (
      sign_out === "remove_cloud" &&
      technology === "OPFS" &&
      identifier === "openpost-render-ahead-v1"
    ) {
      // The piece store also cancels pending writes and keeps local projects.
      result.directories.push(identifier);
      continue;
    }
    if (sign_out !== "remove") throw new Error(`Missing or invalid sign_out for ${label}`);
    if (technology === "localStorage" || technology === "sessionStorage") {
      result[technology][identifier_kind].push(identifier);
    } else if (technology === "Cache Storage" && identifier_kind === "exact") {
      result.caches.push(identifier);
    } else if (technology === "IndexedDB" && identifier_kind === "exact") {
      if (database) result.stores.push({ database, store: identifier });
      else result.databases.push(identifier);
    } else if (technology === "OPFS" && identifier_kind === "exact" && !directory) {
      result.directories.push(identifier);
    } else {
      throw new Error(`Unsupported sign_out removal for ${label}`);
    }
  }
  return result;
}

export function syncSignOutStorage(entries, check = false) {
  const content = formatSource(fileURLToPath(output), JSON.stringify(signOutStorage(entries)), {
    config: fileURLToPath(new URL("../apps/web/.oxfmtrc.json", import.meta.url)),
  });
  if (check) {
    if (readFileSync(output, "utf8") !== content)
      throw new Error("Sign-out storage is stale. Run bun scripts/generate-sign-out-storage.mjs");
  } else writeFileSync(output, content);
}

if (import.meta.main) {
  const inventory = new URL("../packages/legal-policy/src/privacy-inventory.json", import.meta.url);
  syncSignOutStorage(JSON.parse(readFileSync(inventory, "utf8")).browser_storage);
}
