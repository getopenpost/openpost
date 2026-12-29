import { resolveAndCopyReferences } from "@scalar/json-magic/bundle";
import type { Document, OperationItem } from "fumadocs-openapi";

/** Keep endpoint pages independent of unrelated schemas in the full API contract. */
export function operationDocument(document: Document, operations: OperationItem[]): Document {
  const result: Document = {
    ...document,
    paths: {},
    components: { securitySchemes: document.components?.securitySchemes },
    webhooks: undefined,
  };
  for (const { path, method } of operations) {
    // Include shared parameters, servers and extensions, but skip sibling
    // methods before resolving their (potentially large) schema graphs.
    for (const key of Object.keys(document.paths?.[path] ?? {})) {
      if (key !== method && /^(get|put|post|delete|options|head|patch|trace|query)$/.test(key))
        continue;
      const pointer = [path, key]
        .map((part) => part.replaceAll("~", "~0").replaceAll("/", "~1"))
        .join("/");
      resolveAndCopyReferences(result, document, `/paths/${pointer}`, "x-ext", "", true);
    }
  }
  return result;
}
