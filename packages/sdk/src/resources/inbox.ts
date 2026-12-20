import { validatePage } from "../pagination.js";
import type { HttpClient } from "../client.js";
import type { EngagementPage, EngagementDetail, RefreshCapabilityOutcome } from "../types.js";

/** Filters selecting Inbox items. */
export interface InboxFilters {
  workspace_id: string;
  kind?: "comment" | "mention" | "review";
  platform?: string;
  account_id?: string;
  publication_id?: string;
  search?: string;
  triage_filter?: "needs_reply" | "leads" | "questions" | "support" | "suspected_spam";
  archived?: boolean;
  follow_up_only?: boolean;
}

/** Filters and paging for `inbox.list`. Follow `next_cursor` from the result via `cursor`. */
export interface InboxListQuery extends InboxFilters {
  unread_only?: boolean;
  /** 1 to 100. Default 50. */
  limit?: number;
  offset?: number;
  cursor?: string;
}

/**
 * Input for `inbox.act`. Reuse the same `client_operation_id` when resending an interrupted action, or a reply can post twice.
 */
export interface InboxActionInput {
  workspace_id: string;
  action: "reply" | "delete_reply" | "hide" | "delete" | "like" | "unlike";
  message?: string;
  client_operation_id: string;
}

/**
 * Stored Inbox activity such as comments, mentions, and reviews. See {@link https://openpo.st/docs/automate/sdk#read-inbox-activity}.
 */
export class Inbox {
  constructor(private readonly http: HttpClient) {}

  /** Lists saved Inbox items. Reads saved state only; use `refresh` to collect new activity. */
  async list(query: InboxListQuery): Promise<EngagementPage> {
    validatePage(query, 100);
    return (await this.http.get("/api/v1/engagement", {
      query: { ...query },
    })) as EngagementPage;
  }

  /** Returns one Inbox item with its detail. */
  async get(workspaceId: string, itemId: string): Promise<EngagementDetail> {
    return (await this.http.get(`/api/v1/engagement/${encodeURIComponent(itemId)}`, {
      query: { workspace_id: workspaceId },
    })) as EngagementDetail;
  }

  /** Queues a new collection of Inbox activity. */
  async refresh(workspaceId: string): Promise<RefreshCapabilityOutcome> {
    return (await this.http.post("/api/v1/engagement/refresh", {
      workspace_id: workspaceId,
    })) as RefreshCapabilityOutcome;
  }

  /** Updates read, archive and follow-up flags independently by item ID. */
  async setState(input: {
    workspace_id: string;
    ids: string[];
    read?: boolean;
    archived?: boolean;
    follow_up?: boolean;
  }): Promise<void> {
    await this.http.post("/api/v1/engagement/state", input);
  }

  /**
   * Marks all items matching the filters as read.
   * @returns The number of items updated.
   */
  async markRead(filters: InboxFilters): Promise<{ updated_count: number }> {
    return (await this.http.post("/api/v1/engagement/read", filters)) as { updated_count: number };
  }

  /**
   * Queues a durable action on an item, such as a reply. Wait for the returned job before replacing another review reply, then read the item to check its state.
   * @returns The job ID; pass it to `jobs.wait`.
   */
  async act(itemId: string, input: InboxActionInput): Promise<{ job_id: string }> {
    return (await this.http.post(
      `/api/v1/engagement/${encodeURIComponent(itemId)}/actions`,
      input,
    )) as { job_id: string };
  }
}
