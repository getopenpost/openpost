import type { HttpClient, QueryValue } from "../client.js";
import type { Job, ListJobsQuery, WaitOptions } from "../types.js";
import { waitForJob } from "../wait.js";

/**
 * Background jobs. Publishing actions return a `job_id`. See {@link https://openpo.st/docs/automate/sdk/reliability}.
 */
export class Jobs {
  constructor(private readonly http: HttpClient) {}

  /** Lists jobs, filtered by workspace and status. */
  async list(query: ListJobsQuery = {}): Promise<Job[]> {
    const params: Record<string, QueryValue> = {
      workspace_id: query.workspace_id,
      status: query.status,
      limit: query.limit,
      offset: query.offset,
    };
    return (await this.http.get("/api/v1/jobs", { query: params })) as Job[];
  }

  /** Returns one job. */
  async get(id: string): Promise<Job> {
    return (await this.http.get(`/api/v1/jobs/${encodeURIComponent(id)}`)) as Job;
  }

  /**
   * Polls a job until it completes. Never reruns the action that created the job. A scheduled job stays pending until its time, so do not wait on it in a short-lived process.
   * @param options `timeoutMs` (default 120000) and `intervalMs` (default 3000).
   * @returns The completed job.
   * @throws OpenPostError with code `operation_failed` when the job fails, `timeout` when it is still running at the deadline, or `validation` for invalid options.
   * @example
   * const action = await openpost.posts.publishNow(post.id, post.revision);
   * if (action.job_id) {
   *   const job = await openpost.jobs.wait(action.job_id);
   *   console.log(job.status);
   * }
   * @see {@link https://openpo.st/docs/automate/sdk/reliability}
   */
  async wait(id: string, options: WaitOptions = {}): Promise<Job> {
    return waitForJob(id, () => this.get(id), options);
  }
}
