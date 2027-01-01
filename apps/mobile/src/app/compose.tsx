import { Redirect, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useState, useSyncExternalStore } from "react";

import { PostComposer } from "@/components/composer/composer";
import { LaunchPlaceholder } from "@/components/query-state";
import { BodyText, Button, Screen } from "@/components/ui";
import { type KeptEdits, keptEditsScope, readKeptEdits } from "@/lib/composer/kept-edits";
import { blankPost, keptEditsKey, plannedTime } from "@/lib/composer/new-post";
import { useLaunchSession } from "@/lib/launch-session";
import { closeComposer } from "@/lib/open-composer";
import { useWorkspaceCapabilities, useWorkspaceId } from "@/lib/queries";
import { getQueryOnline, subscribeQueryOnline } from "@/lib/query-lifecycle";

/** A link can start the app here, before the saved session is read. */
export default function ComposeScreen() {
  const launch = useLaunchSession();
  const workspaceId = useWorkspaceId();
  const online = useSyncExternalStore(subscribeQueryOnline, getQueryOnline);
  if (launch.state.status === "loading") return <LaunchPlaceholder pending offline={!online} />;
  if (!workspaceId) return <Redirect href="/" />;
  return <NewPost workspaceId={workspaceId} />;
}

/** A new post. It opens without asking the server, and the first words create the draft. */
function NewPost({ workspaceId }: { workspaceId: string }) {
  const params = useLocalSearchParams<{ at?: string; day?: string }>();
  const workspace = useWorkspaceCapabilities();
  const [post] = useState(() => blankPost(workspaceId, plannedTime(params)));
  const [kept, setKept] = useState<KeptEdits | null>();
  useEffect(() => {
    let open = true;
    void readKeptEdits(keptEditsScope(keptEditsKey(post)))
      .catch(() => null)
      .then((edits) => {
        if (!open) return;
        // Words from last time keep their own plan, unless this visit came with one.
        setKept(edits && { ...edits, scheduledAt: post.scheduled_at ?? edits.scheduledAt });
      });
    return () => {
      open = false;
    };
  }, [post]);
  if (workspace && !workspace.can_edit)
    return (
      <Screen style={{ gap: 12, padding: 20 }}>
        <Stack.Screen options={{ headerShown: false }} />
        <BodyText>You can read posts in this workspace, but not write them.</BodyText>
        <Button title="Close" intent="ordinary" onPress={closeComposer} />
      </Screen>
    );
  if (kept === undefined) return <Screen>{null}</Screen>;
  return <PostComposer autoFocus kept={kept} publication={post} />;
}
