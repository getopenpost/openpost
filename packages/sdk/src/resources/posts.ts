import type { HttpClient, QueryValue } from "../client.js";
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
import { resolveWaitOptions } from "../wait.js";

const TERMINAL_STATUSES = new Set(["published", "failed"]);

function encodeId(id: string): string {
  return encodeURIComponent(id);
}

/**
 * Posts and their per-account variants. Creating or editing never publishes. See {@link https://openpo.st/docs/automate/sdk/posts}.
 */
export class Posts {
  constructor(private readonly http: HttpClient) {}

  /** Lists posts, filtered by workspace, status, platform, or calendar range. */
  async list(query: ListPostsQuery = {}): Promise<Post[]> {
    const params: Record<string, QueryValue> = {
      workspace_id: query.workspace_id,
      status: query.status,
      activity_bucket: query.activity_bucket,
      content_profile: query.content_profile,
      platform: query.platform,
      calendar_from: query.calendar_from,
      calendar_before: query.calendar_before,
      limit: query.limit,
      offset: query.offset,
    };
    return (await this.http.get("/api/v1/publications", {
      query: params,
    })) as Post[];
  }

  /** Returns one post, including its `revision` and per-account `renditions`. */
  async get(id: string): Promise<Post> {
    return (await this.http.get(`/api/v1/publications/${encodeId(id)}`)) as Post;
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
    if (options.throwOnInvalid && !result.valid) {
      const detail = result.issues.map((issue) => issue.message).join("; ") || "Post is invalid";
      throw new OpenPostError(detail, { code: "validation", details: result });
    }
    return result;
  }

  /**
   * Queues the post for its `scheduled_at` time. Set `scheduled_at` with `create` or `update` first. The returned job stays pending until then.
   * @param expectedRevision The revision you last read.
   * @throws OpenPostError with code `conflict` when the revision is stale.
   * @example
   * const action = await openpost.posts.schedule(post.id, post.revision);
   * // Store post.id and action.job_id; do not jobs.wait for a future time.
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
   * @returns The action; wait on `job_id` when set.
   * @throws OpenPostError with code `conflict` when the revision is stale.
   * @example
   * const action = await openpost.posts.publishNow(post.id, post.revision);
   * if (action.job_id) await openpost.jobs.wait(action.job_id);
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
    const params: Record<string, QueryValue> = { limit };
    return (await this.http.get(`/api/v1/publications/${encodeId(id)}/events`, {
      query: params,
    })) as PostEvent[];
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
    const { timeoutMs, intervalMs } = resolveWaitOptions(options);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const post = await this.get(id);
      if (TERMINAL_STATUSES.has(post.status)) return post;
      if (Date.now() >= deadline) {
        throw new OpenPostError(`Timed out waiting for post ${id} (still ${post.status})`, {
          code: "timeout",
          details: { status: post.status },
        });
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(intervalMs, deadline - Date.now())),
      );
    }
  }
}
