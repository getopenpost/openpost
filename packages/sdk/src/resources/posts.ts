import type { HttpClient } from "../client.js";
import {
  cursorPage,
  listPage,
  validatePage,
  type CursorPage,
  type ListPage,
} from "../pagination.js";
import type {
  CreatePostInput,
  ListPostsQuery,
  Post,
  PostAction,
  PostEvent,
  PostVariantInput,
  PostValidation,
  UpdatePostInput,
  WaitOptions,
} from "../types.js";
import { OpenPostError } from "../errors.js";
import { waitForPost } from "../wait.js";

function encodeId(id: string): string {
  return encodeURIComponent(id);
}

/**
 * Posts and their per-account variants. Creating or editing never publishes. See {@link https://openpo.st/docs/automate/sdk/posts}.
 */
export class Posts {
  constructor(
    private readonly http: HttpClient,
    private readonly workspaceId: (override?: string) => string,
  ) {}

  /** Returns one array of posts. Use listPage for continuation. */
  async list(query: ListPostsQuery = {}): Promise<Post[]> {
    return (await this.listPage(query)).items;
  }

  /** Follow next_cursor for newest-first results, or next_offset for calendar queries. */
  async listPage(query: ListPostsQuery = {}): Promise<ListPage<Post>> {
    if (query.cursor && (query.calendar_order || query.calendar_from || query.calendar_before)) {
      throw new OpenPostError("Calendar queries use offset pagination", {
        code: "validation",
      });
    }
    return listPage(this.http, "/api/v1/publications", {
      ...query,
      workspace_id: this.workspaceId(query.workspace_id),
    });
  }

  /** Returns one post, including its `revision` and per-account `renditions`. */
  async get(id: string, signal?: AbortSignal): Promise<Post> {
    return (await this.http.get(`/api/v1/publications/${encodeId(id)}`, { signal })) as Post;
  }

  /**
   * Creates a draft post. It does not publish. Omit `social_account_ids` for a draft without destinations; pass `social_set_id` to copy a Social Set's accounts and defaults.
   * @returns The post, with the `revision` to pass to later actions.
   * @example
   * const draft = await openpost.posts.create({
   *   workspace_id: openpost.workspaceId(),
   *   title: "Launch day",
   *   content_profile: "short_text",
   *   source_text: "We just shipped the new import flow.",
   *   social_account_ids: ["acc_linkedin", "acc_x"],
   * });
   * @see {@link https://openpo.st/docs/automate/sdk/posts#create-a-draft}
   */
  async create(input: CreatePostInput): Promise<Post> {
    return (await this.http.post("/api/v1/publications", input)) as Post;
  }

  /**
   * Updates a post. `input.expected_revision` must be the revision you last read.
   * @throws OpenPostError with code `conflict` when the revision is stale.
   */
  async update(id: string, input: UpdatePostInput): Promise<Post> {
    return (await this.http.put(`/api/v1/publications/${encodeId(id)}`, input)) as Post;
  }

  /**
   * Deletes a draft or scheduled post. Published posts stay on the network.
   * The request always confirms and sends the revision you saw, so stale
   * automation cannot remove a post it never read.
   * @param expectedRevision The revision you last read.
   * @throws OpenPostError with code `conflict` when the revision is stale.
   */
  async remove(id: string, expectedRevision: number): Promise<PostAction> {
    return (await this.http.delete(
      `/api/v1/publications/${encodeId(id)}?confirm=true&expected_revision=${expectedRevision}`,
    )) as PostAction;
  }

  /**
   * Checks the post against each network's rules without publishing.
   * @param options Set `throwOnInvalid` to throw instead of returning issues.
   * @throws OpenPostError with code `validation` when `throwOnInvalid` is set and the post is invalid; `details` holds the result.
   * @example
   * await openpost.posts.validate(post.id, { throwOnInvalid: true });
   * @see {@link https://openpo.st/docs/automate/sdk/posts#validate-and-publish-now}
   */
  async validate(id: string, options: { throwOnInvalid?: boolean } = {}): Promise<PostValidation> {
    const result = (await this.http.post(
      `/api/v1/publications/${encodeId(id)}/validate`,
      {},
    )) as PostValidation;
    result.issues ??= [];
    if (options.throwOnInvalid && !result.valid) {
      const messages = result.issues
        .filter((issue) => issue.severity === "error")
        .map((issue) => {
          const message = issue.fallback_message || issue.message || issue.code;
          return issue.provider ? `${issue.provider}: ${message}` : message;
        });
      const detail = [...new Set(messages)].join("; ") || "Post is invalid";
      throw new OpenPostError(detail, { code: "validation", details: result });
    }
    return result;
  }

  /**
   * Queues the post for its `scheduled_at` time. Set `scheduled_at` with `create` or `update` first. Delivery starts then.
   * @param expectedRevision The revision you last read.
   * @throws OpenPostError with code `conflict` when the revision is stale.
   * @example
   * await openpost.posts.schedule(post.id, post.revision);
   * // Store post.id and read the post after its time; do not wait for it here.
   * @see {@link https://openpo.st/docs/automate/sdk/posts#validate-and-publish-now}
   */
  async schedule(id: string, expectedRevision: number): Promise<PostAction> {
    return (await this.http.post(`/api/v1/publications/${encodeId(id)}/schedule`, {
      expected_revision: expectedRevision,
    })) as PostAction;
  }

  /**
   * Queues the post for immediate publishing. Queued does not mean delivered; read the outcome with `wait` or `summarizePost`. The SDK never retries this call: if the response is lost, read the post before publishing again.
   * @param expectedRevision The revision you last read.
   * @returns The action, with the first delivery job. Every account has its own, so use `posts.wait` for the whole post.
   * @throws OpenPostError with code `conflict` when the revision is stale.
   * @example
   * await openpost.posts.publishNow(post.id, post.revision);
   * const result = await openpost.posts.wait(post.id);
   * @see {@link https://openpo.st/docs/automate/sdk/posts#validate-and-publish-now}
   */
  async publishNow(id: string, expectedRevision: number): Promise<PostAction> {
    return (await this.http.post(`/api/v1/publications/${encodeId(id)}/publish-now`, {
      expected_revision: expectedRevision,
    })) as PostAction;
  }

  /**
   * Cancels a scheduled post.
   * @param expectedRevision The revision you last read.
   * @throws OpenPostError with code `conflict` when the revision is stale.
   */
  async cancel(id: string, expectedRevision: number): Promise<PostAction> {
    return (await this.http.post(`/api/v1/publications/${encodeId(id)}/cancel`, {
      expected_revision: expectedRevision,
    })) as PostAction;
  }

  /** Retries only the failed variants, without republishing the ones that succeeded. */
  async retryFailed(id: string): Promise<PostAction> {
    return (await this.http.post(
      `/api/v1/publications/${encodeId(id)}/retry-failed`,
      {},
    )) as PostAction;
  }

  /** Returns the post's event history. Use it to inspect the real outcome. */
  async events(id: string, limit?: number): Promise<PostEvent[]> {
    return (await this.eventsPage(id, limit === undefined ? {} : { limit })).items;
  }

  /** Follow next_cursor for older entries. */
  async eventsPage(
    id: string,
    query: { limit?: number; cursor?: string } = {},
  ): Promise<CursorPage<PostEvent>> {
    validatePage(query);
    const { body, headers } = await this.http.getForResponse(
      `/api/v1/publications/${encodeId(id)}/events`,
      query,
    );
    const page = cursorPage<PostEvent>(body, headers);
    if (page.has_more && (!page.next_cursor || page.next_cursor === query.cursor)) {
      throw new OpenPostError("The events page did not return a usable cursor.", {
        code: "validation",
      });
    }
    return page;
  }

  /**
   * Saves per-account variants. This replaces the saved destination set, so send every variant you want to keep.
   * @param expectedRevision The revision you last read.
   * @throws OpenPostError with code `conflict` when the revision is stale, or when an account has several subdestinations and a variant lacks `target_key`.
   * @see {@link https://openpo.st/docs/automate/sdk/posts#customize-a-destination}
   */
  async upsertVariants(
    id: string,
    expectedRevision: number,
    variants: PostVariantInput[],
  ): Promise<Post> {
    return (await this.http.put(`/api/v1/publications/${encodeId(id)}/renditions`, {
      expected_revision: expectedRevision,
      renditions: variants,
    })) as Post;
  }

  /**
   * Permanently removes one account's saved variant.
   * @param targetKey Subdestination to remove; required when the account has several (otherwise the API answers `conflict`).
   */
  async deleteVariant(
    id: string,
    accountId: string,
    expectedRevision: number,
    targetKey?: string,
  ): Promise<PostAction> {
    const params = new URLSearchParams({
      confirm: "true",
      expected_revision: String(expectedRevision),
    });
    if (targetKey) params.set("target_key", targetKey);
    return (await this.http.delete(
      `/api/v1/publications/${encodeId(id)}/renditions/${encodeId(accountId)}?${params}`,
    )) as PostAction;
  }

  /**
   * Retries one account's failed variant.
   * @param targetKey Subdestination to retry, when the account has several.
   */
  async retryVariant(id: string, accountId: string, targetKey?: string): Promise<PostAction> {
    const params = new URLSearchParams();
    if (targetKey) params.set("target_key", targetKey);
    const suffix = params.size > 0 ? `?${params}` : "";
    return (await this.http.post(
      `/api/v1/publications/${encodeId(id)}/renditions/${encodeId(accountId)}/retry${suffix}`,
      {},
    )) as PostAction;
  }

  /**
   * Polls the post until it is `published` or `failed`. Use it after `schedule` or `publishNow`, then read per-account results.
   * @param options `timeoutMs` (default 120000) and `intervalMs` (default 3000).
   * @returns The post in its final status.
   * @throws OpenPostError with code `timeout` when it is still not final at the deadline, or `validation` for invalid options.
   * @example
   * const result = await openpost.posts.wait(post.id, { timeoutMs: 120_000 });
   * for (const rendition of result.renditions) {
   *   console.log(rendition.platform, rendition.status, rendition.external_url);
   * }
   * @see {@link https://openpo.st/docs/automate/sdk/posts#read-the-outcome}
   */
  async wait(id: string, options: WaitOptions = {}): Promise<Post> {
    return waitForPost(id, (signal) => this.get(id, signal), options);
  }
}
