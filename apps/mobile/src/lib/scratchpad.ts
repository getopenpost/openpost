import type { components } from "@openpost/api-contract";
import type { ScratchpadItem } from "@openpost/query-catalog";
import {
  captureWorkspaceQueryScope,
  workspaceQueryScopeIsCurrent,
  type WorkspaceQueryScope,
} from "./query-session";

export type ScratchpadInput = components["schemas"]["ScratchpadInput"];

export function scratchpadInput(workspaceId: string, item?: ScratchpadItem): ScratchpadInput {
  if (item && item.workspace_id !== workspaceId)
    throw new Error("Open this item in its Workspace.");
  return {
    workspace_id: workspaceId,
    expected_revision: item?.revision,
    text: item?.text ?? "",
    source_url: item?.source_url ?? "",
    source_author: item?.source_author ?? "",
    source_excerpt: item?.source_excerpt ?? "",
    draft_text: item?.draft_text ?? "",
    planned_date: item?.planned_date ?? "",
    media_ids: item?.media_ids ?? [],
    reference_ids: item?.reference_ids ?? [],
    voice_profile_id: item?.voice_profile_id ?? "",
  };
}

export function sharedSource(text: string, webUrl: string) {
  const url = webUrl.trim() || text.trim().match(/https?:\/\/[^\s]+$/i)?.[0] || "";
  const source_url = /^https?:\/\//i.test(url) ? url : "";
  const source_excerpt =
    source_url && text.trim().endsWith(source_url)
      ? text.trim().slice(0, -source_url.length).trim()
      : text.trim() || url;
  return { source_url, source_excerpt };
}

// Private text stays in memory. Routes carry only the handoff ID.
type Entry = ReturnType<typeof sharedSource> | { idea: string };
let nextId = 0;
let pending: { id: string; scope: WorkspaceQueryScope; entry: Entry } | undefined;
export function sendScratchpadEntry(workspaceId: string, entry: Entry) {
  const id = String(++nextId);
  pending = { id, scope: captureWorkspaceQueryScope(workspaceId), entry };
  return id;
}
export function takeScratchpadEntry(workspaceId: string, id?: string) {
  if (!pending || pending.id !== id) return;
  const { scope, entry } = pending;
  pending = undefined;
  if (workspaceQueryScopeIsCurrent(scope, workspaceId)) return entry;
}
