import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  readMentionMetadata,
  remapMentionMetadata,
  type PostTextValue,
} from "@openpost/platform-text/mentions";
import { api, errorMessage } from "@/lib/api/client";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { mobileRenditionGeneratedText } from "@/lib/publication-renditions";
import { requireCurrentQueryActor, requireCurrentQuerySession } from "@/lib/query-session";
import { workspaceScopeIsCurrent, type EditorMutationScope } from "./scope";
import type { ComposerDraft } from "./use-composer-draft";

export function useComposerGeneration(
  draft: ComposerDraft,
  activeAccounts: ReadonlySet<string>,
  buildOnOpen: boolean,
  celebrateOnOpen: boolean,
  captureScope: () => EditorMutationScope,
  setActionError: (message: string | null) => void,
) {
  const {
    snapshot,
    body,
    canonicalTextEdits,
    annotatedRenditionEdits,
    renditionTextEdits,
    markEditorDirty,
    setBody,
    setCanonicalTextEdits,
    setAnnotatedRenditionEdits,
    setRenditionTextEdits,
  } = draft;
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [celebrationTrigger, setCelebrationTrigger] = useState(celebrateOnOpen ? 1 : 0);
  const autoBuildStarted = useRef(false);
  const celebratedIdea = useRef(celebrateOnOpen);

  const generatePost = useMutation({
    mutationFn: async (scope: EditorMutationScope) => {
      requireCurrentQuerySession(scope);
      const idea = body.trim();
      if (!idea) throw new Error("Jot down an idea first");
      if (activeAccounts.size === 0) throw new Error("Choose at least one destination");
      const { data, error, response } = await api().POST("/post-builder/generate", {
        body: {
          workspace_id: scope.workspaceId,
          idea,
          social_account_ids: [...activeAccounts],
        },
      });
      if (error || !data)
        throw new Error(await errorMessage(response, "Could not generate this draft", error));
      requireCurrentQueryActor(scope);
      const key = snapshot.segments?.[0]?.id ?? "first";
      const previous = canonicalTextEdits[key] ?? {
        body,
        mentions: readMentionMetadata(body, snapshot.segments?.[0]?.settings?.mentions)?.spans,
      };
      try {
        const metadata = remapMentionMetadata(
          previous.body,
          data.source_text,
          previous.mentions === undefined ? undefined : { version: 1, spans: previous.mentions },
        );
        const annotated: Record<string, Record<string, PostTextValue>> = {
          ...annotatedRenditionEdits,
        };
        const textEdits = { ...renditionTextEdits };
        for (const rendition of data.renditions ?? []) {
          const next = mobileRenditionGeneratedText(
            snapshot,
            rendition.social_account_id,
            rendition.body,
            textEdits[rendition.social_account_id],
            annotated[rendition.social_account_id],
          );
          textEdits[rendition.social_account_id] = next.textEdits;
          annotated[rendition.social_account_id] = next.annotated;
        }
        return {
          generated: data,
          key,
          canonical: { body: data.source_text, mentions: metadata?.spans },
          annotated,
          textEdits,
        };
      } catch {
        throw new Error(
          "The generated text changes a selected mention. Edit its mention choices before generating again.",
        );
      }
    },
    onSuccess: ({ generated, key, canonical, annotated, textEdits }, scope) => {
      if (!workspaceScopeIsCurrent(scope)) return;
      markEditorDirty();
      setBody(generated.source_text);
      setCanonicalTextEdits((current) => ({ ...current, [key]: canonical }));
      setAnnotatedRenditionEdits(annotated);
      setRenditionTextEdits(textEdits);
      setStatusMessage("Generated draft ready. Review it before you queue it.");
      setActionError(null);
      void successHaptic();
      if (!celebratedIdea.current) {
        celebratedIdea.current = true;
        setCelebrationTrigger((current) => current + 1);
      }
    },
    onError: (error, scope) => {
      if (!workspaceScopeIsCurrent(scope)) return;
      setActionError(error.message);
      void errorHaptic();
    },
  });

  useEffect(() => {
    if (!buildOnOpen || autoBuildStarted.current || activeAccounts.size === 0) return;
    autoBuildStarted.current = true;
    generatePost.mutate(captureScope());
  }, [activeAccounts.size, buildOnOpen, generatePost, captureScope]);

  return {
    generatePost: {
      pending: generatePost.isPending,
      run: () => generatePost.mutate(captureScope()),
    },
    statusMessage,
    celebrationTrigger,
  };
}
