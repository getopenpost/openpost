import type { components } from "@openpost/api-contract";
import type { QueryClient } from "@tanstack/query-core";
import { throwIfAborted, type JobStatusQueryAPI } from "@openpost/query-catalog";
import { inboxAbortScope } from "./abort";
import { waitForInboxJobs } from "./jobs";

const STILL_CHECKING = "The networks are still answering. New items appear here as they arrive.";

type RefreshOutcome = components["schemas"]["RefreshCapabilityOutcome"];
export function lastSuccessfulSync(
  states: readonly { social_account_id: string; last_success_at?: string }[] | null | undefined,
  accountId = "",
) {
  return states
    ?.filter((state) => !accountId || state.social_account_id === accountId)
    .map((state) => state.last_success_at)
    .filter(
      (value): value is string =>
        !!value && !value.startsWith("0001-") && Number.isFinite(Date.parse(value)),
    )
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
}
/**
 * Pull-to-refresh owns collection admission; ordinary page reads remain stored-only.
 * It answers only what someone has to know: the list itself shows what arrived, and the
 * line under it says when it was last synced.
 */
export async function refreshInbox({
  canEdit,
  queue,
  reloadStored,
  api,
  queryClient,
  workspaceId,
  signal,
}: {
  canEdit: boolean;
  queue(signal: AbortSignal): Promise<RefreshOutcome>;
  reloadStored(): Promise<unknown>;
  api: JobStatusQueryAPI;
  queryClient: QueryClient;
  workspaceId: string;
  signal: AbortSignal;
}): Promise<string | undefined> {
  throwIfAborted(signal);
  if (!canEdit) {
    await reloadStored();
    throwIfAborted(signal);
    return undefined;
  }
  const deadline = inboxAbortScope([signal], 30_000);
  const boundedSignal = deadline.signal;
  try {
    const receipt = await queue(boundedSignal);
    throwIfAborted(boundedSignal);
    const jobs = receipt.job_ids ?? [];
    const result =
      receipt.status === "queued" && jobs.length
        ? await waitForInboxJobs({
            api,
            queryClient,
            workspaceId,
            jobIds: jobs,
            signal: boundedSignal,
          })
        : undefined;
    throwIfAborted(signal);
    await reloadStored();
    throwIfAborted(signal);
    if (receipt.status === "failed" || result?.outcome === "failed")
      return `Could not check the networks. ${result?.jobs.find((job) => job.status === "failed")?.last_error || "Check the account settings and try again."}`;
    if (receipt.status === "unavailable")
      return "These accounts cannot be checked for new items right now.";
    if (result?.outcome === "running") return STILL_CHECKING;
    if (result?.outcome === "check") return "Could not confirm that every network was checked.";
    return undefined;
  } catch (error) {
    throwIfAborted(signal);
    if (deadline.timedOut()) return STILL_CHECKING;
    throw error;
  } finally {
    deadline.dispose();
  }
}
