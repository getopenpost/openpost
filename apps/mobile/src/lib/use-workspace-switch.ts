import { router } from "expo-router";
import { useCallback, useRef, useState } from "react";

import { destinationState } from "@/lib/first-use";
import { idleWorkspaceSelection, selectWorkspaceForNavigation } from "@/lib/workspace-selection";

/** Moves to a workspace, one request at a time, and reports what to retry when it fails. */
export function useWorkspaceSwitch() {
  const [selection, setSelection] = useState(idleWorkspaceSelection);
  const inFlight = useRef(false);

  const switchTo = useCallback(async (id: string) => {
    if (inFlight.current) return false;
    inFlight.current = true;
    try {
      return await selectWorkspaceForNavigation(
        id,
        () => router.replace(destinationState(null).route),
        setSelection,
      );
    } finally {
      inFlight.current = false;
    }
  }, []);

  return { selection, switchTo };
}
