import { InboxSessionBoundary } from "@/components/inbox/session-boundary";
import { TabShell } from "@/components/tabs/tab-shell";

export default function TabLayout() {
  return (
    <InboxSessionBoundary>
      <TabShell />
    </InboxSessionBoundary>
  );
}
