import type { HttpClient, QueryValue } from "./client.js";
import { OpenPostError } from "./errors.js";

export interface CursorPage<T> {
  items: T[];
  has_more: boolean;
  next_cursor?: string;
}

export interface ListPage<T> extends CursorPage<T> {
  /** Jobs report the total on the first page and zero on cursor pages. */
  total: number;
  limit: number;
  offset: number;
  /** Calendar pages continue by offset instead of cursor. */
  next_offset?: number;
}

interface PageQuery {
  limit?: number;
  offset?: number;
  cursor?: string;
}

export function validatePage({ limit, offset, cursor }: PageQuery, maxLimit = 200): void {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > maxLimit)) {
    throw new OpenPostError(`limit must be an integer from 1 to ${maxLimit}`, {
      code: "validation",
    });
  }
  if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) {
    throw new OpenPostError("offset must be a nonnegative integer", {
      code: "validation",
    });
  }
  if (cursor && offset) {
    throw new OpenPostError("Use either cursor or offset", {
      code: "validation",
    });
  }
}

export function cursorPage<T>(body: unknown, headers: Headers): CursorPage<T> {
  if (body != null && !Array.isArray(body)) {
    throw new OpenPostError("Expected a list in the page response.", { code: "validation" });
  }
  const items: T[] = body ?? [];
  const next = headers.get("X-Next-Cursor");
  const has_more = headers.get("X-Has-More") === "true";
  return next && has_more ? { items, has_more, next_cursor: next } : { items, has_more };
}

export async function listPage<T>(
  http: HttpClient,
  path: string,
  query: Record<string, QueryValue> & PageQuery,
): Promise<ListPage<T>> {
  validatePage(query);
  const { body, headers } = await http.getForResponse(path, query);
  const page = cursorPage<T>(body, headers);
  const offset = Number(headers.get("X-Offset") ?? query.offset ?? 0);
  const next = headers.get("X-Next-Offset");
  if (
    page.has_more &&
    (page.next_cursor
      ? page.next_cursor === query.cursor
      : !Number.isSafeInteger(Number(next)) || Number(next) <= offset)
  ) {
    throw new OpenPostError("The page did not return a usable continuation.", {
      code: "validation",
    });
  }
  return {
    ...page,
    total: Number(headers.get("X-Total-Count") ?? page.items.length),
    limit: Number(headers.get("X-Limit") ?? query.limit ?? 50),
    offset,
    ...(page.has_more && !page.next_cursor && next ? { next_offset: Number(next) } : {}),
  };
}

/**
 * Bounds for {@link iterateOffsetPages}. Each must be a positive safe integer.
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
  for (const [name, value] of Object.entries({ "page limit": limit, maxPages, maxItems })) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new OpenPostError(`Invalid ${name}: ${String(value)}`, { code: "validation" });
    }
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
