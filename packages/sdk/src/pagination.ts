import { OpenPostError } from "./errors.js";

/**
 * Bounds for {@link iterateOffsetPages}.
 */
export interface OffsetPageOptions {
  /** Page size. Default 100. */
  limit?: number;
  /** Maximum pages to fetch. Default 100. */
  maxPages?: number;
  /** Maximum items to yield. Default 10000. */
  maxItems?: number;
}

/**
 * Iterates an offset-paged list, stopping at the first empty or short page.
 * @throws OpenPostError with code `validation` for invalid bounds, or when `maxPages` or `maxItems` is exceeded.
 */
export async function* iterateOffsetPages<T>(
  fetchPage: (offset: number, limit: number) => Promise<T[]>,
  options: OffsetPageOptions = {},
): AsyncGenerator<T, void, void> {
  const limit = options.limit ?? 100;
  const maxPages = options.maxPages ?? 100;
  const maxItems = options.maxItems ?? 10_000;
  if (!Number.isFinite(limit) || limit <= 0) {
    throw new OpenPostError(`Invalid page limit: ${String(options.limit)}`, {
      code: "validation",
    });
  }
  if (!Number.isFinite(maxPages) || maxPages <= 0) {
    throw new OpenPostError(`Invalid maxPages: ${String(options.maxPages)}`, {
      code: "validation",
    });
  }
  if (!Number.isFinite(maxItems) || maxItems <= 0) {
    throw new OpenPostError(`Invalid maxItems: ${String(options.maxItems)}`, {
      code: "validation",
    });
  }
  let yielded = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const items = await fetchPage(page * limit, limit);
    if (items.length === 0) return;
    for (const item of items) {
      if (yielded >= maxItems) {
        throw new OpenPostError(
          `Stopped after ${maxItems} items: narrow the query or raise maxItems`,
          { code: "validation" },
        );
      }
      yielded += 1;
      yield item;
    }
    if (items.length < limit) return;
  }
  throw new OpenPostError(`Stopped after ${maxPages} pages: narrow the query or raise maxPages`, {
    code: "validation",
  });
}
