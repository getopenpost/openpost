import { createHeaders, type CreateOptions, type HttpClient } from "../client.js";
import type { Workspace } from "../types.js";

/** Workspaces the token can open. */
export class Workspaces {
  constructor(private readonly http: HttpClient) {}

  /**
   * Lists the workspaces the token can open. Use an ID from the result as `workspaceId`.
   * @returns The workspaces.
   */
  async list(): Promise<Workspace[]> {
    return (await this.http.get("/api/v1/workspaces")) as Workspace[];
  }

  /** Creates a workspace named `name`. */
  async create(name: string, options?: CreateOptions): Promise<Workspace> {
    return (await this.http.post(
      "/api/v1/workspaces",
      { name },
      { headers: createHeaders(options) },
    )) as Workspace;
  }
}
