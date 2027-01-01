import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { postsWithKeptEdits } from "./kept-edits";

const NONE: ReadonlySet<string> = new Set();

/** The posts in this list with edits on this phone that were never saved, as of the last visit. */
export function useUnsavedPosts(posts: readonly { id: string }[]): ReadonlySet<string> {
  const [unsaved, setUnsaved] = useState(NONE);
  useFocusEffect(
    useCallback(() => {
      let open = true;
      void postsWithKeptEdits(posts.map(({ id }) => id))
        .catch(() => NONE)
        .then((ids) => {
          if (open) setUnsaved(ids.size ? ids : NONE);
        });
      return () => {
        open = false;
      };
    }, [posts]),
  );
  return unsaved;
}
