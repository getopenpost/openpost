import { inboxSummaryQueryOptions } from "@openpost/query-catalog";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { mobileInboxAPI } from "@/lib/inbox/api";
import { useWorkspaceId } from "@/lib/queries";

/** Unread chats and activity together. The tab bar is the only place that polls it. */
export function useUnreadCount(): number {
  const workspaceId = useWorkspaceId() ?? "";
  const [isForeground, setIsForeground] = useState(() => AppState.currentState === "active");
  const appState = useRef(AppState.currentState);
  const { data, refetch } = useQuery({
    ...inboxSummaryQueryOptions(mobileInboxAPI, workspaceId),
    refetchInterval: isForeground ? 60_000 : false,
  });

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      const wasActive = appState.current === "active";
      appState.current = next;
      const active = next === "active";
      setIsForeground(active);
      if (active && !wasActive && workspaceId) void refetch();
    });
    return () => subscription.remove();
  }, [workspaceId, refetch]);

  return (data?.unread_conversations ?? 0) + (data?.unread_comments ?? 0);
}
