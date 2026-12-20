import { createHeaders, type CreateOptions, type HttpClient } from "../client.js";
import type { CreateSocialSetInput, SocialSet } from "../types.js";

/** Social Sets: saved groups of accounts with destination defaults. */
export class SocialSets {
  constructor(private readonly http: HttpClient) {}

  /** Lists the workspace's Social Sets. */
  async list(workspaceId: string): Promise<SocialSet[]> {
    return (await this.http.get("/api/v1/social-sets", {
      query: { workspace_id: workspaceId },
    })) as SocialSet[];
  }

  /** Create a Social Set with account defaults. Reuse the key for an identical retry. */
  async create(input: CreateSocialSetInput, options?: CreateOptions): Promise<SocialSet> {
    return (await this.http.post("/api/v1/social-sets", input, {
      headers: createHeaders(options),
    })) as SocialSet;
  }

  /** Returns one Social Set. */
  async get(id: string): Promise<SocialSet> {
    return (await this.http.get(`/api/v1/social-sets/${encodeURIComponent(id)}`)) as SocialSet;
  }

  /**
   * Expands a Social Set into account-level defaults. Does not rewrite existing posts; copy the result into the variants you send.
   */
  async resolveSettings(input: Record<string, unknown>): Promise<unknown> {
    return await this.http.post("/api/v1/social-sets/resolve-settings", input);
  }
}
