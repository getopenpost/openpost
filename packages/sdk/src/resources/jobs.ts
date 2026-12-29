import type { HttpClient } from "../client.js";
import { listPage, type ListPage } from "../pagination.js";
import type { Job, ListJobsQuery, WaitOptions } from "../types.js";
import { waitForJob } from "../wait.js";

/**
 * Background jobs. Every account of a post has its own delivery job; follow a whole post with `posts.wait`. See {@link https://openpo.st/docs/automate/sdk/reliability}.
 */
export class Jobs {
  constructor(private readonly http: HttpClient) {}

  /** Lists jobs, filtered by workspace and status. */
  async list(query: ListJobsQuery = {}): Promise<Job[]> {
    return (await this.listPage(query)).items;
  }

  /** Follow next_cursor for older jobs. */
  async listPage(query: ListJobsQuery = {}): Promise<ListPage<Job>> {
    return listPage(this.http, "/api/v1/jobs", { ...query });
  }

  /** Returns one job. */
  async get(id: string, signal?: AbortSignal): Promise<Job> {
    return (await this.http.get(`/api/v1/jobs/${encodeURIComponent(id)}`, { signal })) as Job;
  }

  /**
   * Polls a job until it completes. Never reruns the action that created the job. A scheduled job stays pending until its time, so do not wait on it in a short-lived process.
   * @param options `timeoutMs` (default 120000) and `intervalMs` (default 3000).
   * @returns The completed job.
   * @throws OpenPostError with code `operation_failed` when the job fails, `timeout` when it is still running at the deadline, or `validation` for invalid options.
   * @example
   * const receipt = await openpost.inbox.act(itemId, {
   *   workspace_id: openpost.workspaceId(),
   *   action: "reply",
   *   message: "Thanks for your feedback",
   *   client_operation_id: crypto.randomUUID(),
   * });
   * await openpost.jobs.wait(receipt.job_id);
   * @see {@link https://openpo.st/docs/automate/sdk/reliability}
   */
  async wait(id: string, options: WaitOptions = {}): Promise<Job> {
    return waitForJob(id, (signal) => this.get(id, signal), options);
  }
}
