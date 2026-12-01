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

export class Posts {
  constructor(private readonly http: HttpClient) {}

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

  async get(id: string): Promise<Post> {
    return (await this.http.get(`/api/v1/publications/${encodeId(id)}`)) as Post;
  }

  async create(input: CreatePostInput): Promise<Post> {
    return (await this.http.post("/api/v1/publications", input)) as Post;
  }

  async update(id: string, input: UpdatePostInput): Promise<Post> {
    return (await this.http.put(`/api/v1/publications/${encodeId(id)}`, input)) as Post;
  }

  // Delete requires an explicit confirmation plus the revision the caller
  // saw, so a stale automation cannot remove a post it never read.
  async remove(id: string, expectedRevision: number): Promise<PostAction> {
    return (await this.http.delete(
      `/api/v1/publications/${encodeId(id)}?confirm=true&expected_revision=${expectedRevision}`,
    )) as PostAction;
  }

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

  async schedule(id: string, expectedRevision: number): Promise<PostAction> {
    return (await this.http.post(`/api/v1/publications/${encodeId(id)}/schedule`, {
      expected_revision: expectedRevision,
    })) as PostAction;
  }

  async publishNow(id: string, expectedRevision: number): Promise<PostAction> {
    return (await this.http.post(`/api/v1/publications/${encodeId(id)}/publish-now`, {
      expected_revision: expectedRevision,
    })) as PostAction;
  }

  async cancel(id: string, expectedRevision: number): Promise<PostAction> {
    return (await this.http.post(`/api/v1/publications/${encodeId(id)}/cancel`, {
      expected_revision: expectedRevision,
    })) as PostAction;
  }

  async retryFailed(id: string): Promise<PostAction> {
    return (await this.http.post(
      `/api/v1/publications/${encodeId(id)}/retry-failed`,
      {},
    )) as PostAction;
  }

  async events(id: string, limit?: number): Promise<PostEvent[]> {
    const params: Record<string, QueryValue> = { limit };
    return (await this.http.get(`/api/v1/publications/${encodeId(id)}/events`, {
      query: params,
    })) as PostEvent[];
  }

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

  // targetKey selects the provider subdestination. The server answers 409
  // when an account has multiple destinations and none is given.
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

  async retryVariant(id: string, accountId: string, targetKey?: string): Promise<PostAction> {
    const params = new URLSearchParams();
    if (targetKey) params.set("target_key", targetKey);
    const suffix = params.size > 0 ? `?${params}` : "";
    return (await this.http.post(
      `/api/v1/publications/${encodeId(id)}/renditions/${encodeId(accountId)}/retry${suffix}`,
      {},
    )) as PostAction;
  }

  // wait polls the post until it reaches a terminal status. Use it
  // after schedule or publishNow when the caller needs the outcome.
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
