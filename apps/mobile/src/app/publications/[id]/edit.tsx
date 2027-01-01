import { router, Stack, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";

import { PostComposer } from "@/components/composer/composer";
import { DelayedQueryPlaceholder, InitialQueryError } from "@/components/query-state";
import { BodyText, Button, Screen } from "@/components/ui";
import { type KeptEdits, keptEditsScope, readKeptEdits } from "@/lib/composer/kept-edits";
import { usePublication, useWorkspaceCapabilities } from "@/lib/queries";

const COLD = { paddingHorizontal: 20, paddingTop: 72 };

export default function EditPostScreen() {
  const { id, build, celebrate } = useLocalSearchParams<{
    id: string;
    build?: string;
    celebrate?: string;
  }>();
  const publication = usePublication(id);
  const workspace = useWorkspaceCapabilities();
  const [kept, setKept] = useState<KeptEdits | null>();
  useEffect(() => {
    let open = true;
    void readKeptEdits(keptEditsScope(id))
      .catch(() => null)
      .then((edits) => open && setKept(edits));
    return () => {
      open = false;
    };
  }, [id]);
  const header = <Stack.Screen options={{ headerShown: false }} />;

  if (!workspace?.can_edit)
    return (
      <Screen style={{ gap: 12, padding: 20 }}>
        {header}
        <BodyText>You can read posts in this workspace, but not change them.</BodyText>
        <Button
          title="View post"
          intent="ordinary"
          onPress={() => router.replace({ pathname: "/publications/[id]", params: { id } })}
        />
      </Screen>
    );
  if (kept === undefined || (publication.isPending && !publication.data))
    return (
      <Screen style={COLD}>
        {header}
        <DelayedQueryPlaceholder
          pending
          shape="editor"
          offline={publication.fetchStatus === "paused"}
        />
      </Screen>
    );
  if (!publication.data)
    return (
      <Screen style={COLD}>
        {header}
        <InitialQueryError
          title="Could not open this post"
          message={
            publication.error instanceof Error ? publication.error.message : "Failed to load"
          }
          retry={() => void publication.refetch()}
          secondaryAction={{ label: "Close", onPress: () => router.back() }}
        />
      </Screen>
    );
  return (
    <PostComposer
      key={id}
      buildOnOpen={build === "1"}
      celebrateOnOpen={celebrate === "1"}
      kept={kept}
      publication={publication.data}
      refresh={{ failed: publication.isError, retry: () => void publication.refetch() }}
    />
  );
}
