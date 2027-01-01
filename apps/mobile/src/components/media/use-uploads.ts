import { mediaQueryKeys } from "@openpost/query-catalog";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { errorHaptic, successHaptic } from "@/lib/haptics";
import { uploadAttachment, type PendingAttachment } from "@/lib/media";
import { normalizePickedAttachments, pickMedia } from "@/lib/media-picker";
import { captureWorkspaceQueryScope, workspaceQueryScopeIsCurrent } from "@/lib/query-session";
import { getWorkspaceId } from "@/lib/api/token-store";

export type Upload = { file: PendingAttachment; problem?: string };

/** Files going from the phone to the library, one after another. */
export function useUploads(workspaceId: string) {
  const queryClient = useQueryClient();
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [error, setError] = useState("");
  const waiting = useRef<PendingAttachment[]>([]);
  const sending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function drop(localId: string) {
    setUploads((current) => current.filter(({ file }) => file.localId !== localId));
  }

  // Leaving the screen does not stop it: what was picked still reaches the library.
  async function send() {
    if (sending.current) return;
    sending.current = true;
    const scope = captureWorkspaceQueryScope(workspaceId);
    const current = () => workspaceQueryScopeIsCurrent(scope, getWorkspaceId());
    for (let file = waiting.current.shift(); file && current(); file = waiting.current.shift()) {
      const { localId } = file;
      try {
        await uploadAttachment(file, { workspaceId });
        if (!current()) break;
        // The tile stays until the library has the file, so nothing blinks out of the grid.
        await queryClient.invalidateQueries({ queryKey: mediaQueryKeys.lists(workspaceId) });
        void queryClient.invalidateQueries({ queryKey: mediaQueryKeys.storage(workspaceId) });
        if (!mounted.current) continue;
        drop(localId);
        if (!waiting.current.length) void successHaptic();
      } catch (cause) {
        if (!current() || !mounted.current) continue;
        const problem = cause instanceof Error ? cause.message : "Try again.";
        setUploads((all) =>
          all.map((upload) => (upload.file.localId === localId ? { ...upload, problem } : upload)),
        );
        void errorHaptic();
      }
    }
    sending.current = false;
  }

  function add(files: PendingAttachment[]) {
    waiting.current.push(...files);
    void send();
  }

  return {
    error,
    uploads,
    drop,
    async pick() {
      setError("");
      try {
        const files = normalizePickedAttachments(
          await pickMedia({ source: "library", mediaTypes: ["images", "videos"], multiple: true }),
        );
        setUploads((current) => [...files.map((file) => ({ file })), ...current]);
        // The library shows the newest first, so the last one sent ends up in front.
        add([...files].reverse());
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Could not open your photos. Try again.");
      }
    },
    retry({ file }: Upload) {
      setUploads((current) =>
        current.map((upload) => (upload.file.localId === file.localId ? { file } : upload)),
      );
      add([file]);
    },
  };
}
