import { useEffect, useState } from "react";
import { View } from "react-native";

import { BottomDrawer } from "@/components/bottom-drawer";
import { POST_CARD_GAP, PostCard } from "@/components/posts/post-card";
import { DelayedQueryPlaceholder, InitialQueryError } from "@/components/query-state";
import { BodyText, TextField } from "@/components/ui";
import { formatDateTime, relativeTime } from "@/lib/format";
import { usePostSearch } from "@/lib/post-reads";
import type { PublicationListItem } from "@/lib/queries";

const TYPING_PAUSE_MS = 250;

/** Finds a post of any status by its words. */
export function PostSearch({
  onDismiss,
  onOpen,
}: {
  onDismiss: () => void;
  onOpen: (post: PublicationListItem) => void;
}) {
  const [words, setWords] = useState("");
  const [asked, setAsked] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setAsked(words.trim()), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [words]);
  const search = usePostSearch(asked);
  return (
    <BottomDrawer open title="Search posts" onDismiss={onDismiss}>
      <TextField
        accessibilityLabel="Search posts"
        autoCapitalize="none"
        autoCorrect={false}
        autoFocus
        clearButtonMode="while-editing"
        onChangeText={setWords}
        onSubmitEditing={() => setAsked(words.trim())}
        placeholder="Words in a post"
        returnKeyType="search"
        value={words}
      />
      <DelayedQueryPlaceholder
        pending={Boolean(asked) && search.isPending}
        offline={search.fetchStatus === "paused"}
      />
      {search.isError && !search.data ? (
        <InitialQueryError
          title="Could not search"
          message={
            search.error instanceof Error
              ? search.error.message
              : "Check your connection and try again."
          }
          retry={() => void search.refetch()}
        />
      ) : null}
      {asked && search.data?.length === 0 ? (
        <BodyText accessibilityLiveRegion="polite">No posts with these words.</BodyText>
      ) : null}
      <View style={{ gap: POST_CARD_GAP }}>
        {(asked ? (search.data ?? []) : []).map((post) => (
          <PostCard key={post.id} post={post} detail={postDate(post)} onPress={onOpen} />
        ))}
      </View>
    </BottomDrawer>
  );
}

function postDate(post: PublicationListItem): string {
  const date = post.status === "published" ? post.actual_run_at : post.scheduled_at;
  return date ? formatDateTime(date) : `Edited ${relativeTime(post.updated_at)}`;
}
