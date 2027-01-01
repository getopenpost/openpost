import { useState } from "react";

type RefreshableQuery = {
  readonly isRefetching: boolean;
  readonly refetch: () => Promise<unknown>;
};

/** Background refreshes stay quiet: the spinner moves the page, so only a pull may show it. */
export function usePullRefresh(...queries: RefreshableQuery[]) {
  const [pulled, setPulled] = useState(false);
  return {
    // A paused query is not refetching, so an offline pull never leaves the spinner up.
    refreshing: pulled && queries.some((query) => query.isRefetching),
    onRefresh: () => {
      setPulled(true);
      void Promise.allSettled(queries.map((query) => query.refetch())).then(() => setPulled(false));
    },
  };
}
