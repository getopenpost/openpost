import { useSyncExternalStore } from "react";

/** The last archive or reopen, so the Inbox can offer the way back after a chat closes. */
export interface ArchiveChange {
  workspaceId: string;
  kind: "chat" | "comment";
  id: string;
  /** What happened, not what Undo will do. */
  archived: boolean;
}

let change: ArchiveChange | null = null;
const listeners = new Set<() => void>();

export function setArchiveChange(next: ArchiveChange | null) {
  change = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const snapshot = () => change;

export function useArchiveChange(workspaceId: string) {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  return current?.workspaceId === workspaceId ? current : null;
}
