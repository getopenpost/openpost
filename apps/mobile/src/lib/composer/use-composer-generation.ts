import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { throwIfAborted } from "@openpost/query-catalog";
import {
  readMentionMetadata,
  remapMentionMetadata,
  type PostTextValue,
} from "@openpost/platform-text/mentions";
import { api, errorMessage } from "@/lib/api/client";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { mobileRenditionGeneratedText } from "@/lib/publication-renditions";
import { requireCurrentQueryActor, requireCurrentQuerySession } from "@/lib/query-session";
import { plainReason } from "./plain-reason";
import { workspaceScopeIsCurrent, type EditorMutationScope } from "./scope";
import type { ComposerDraft } from "./use-composer-draft";

type GenerationRequest = { scope: EditorMutationScope; signal: AbortSignal };

export function useComposerGeneration(
  draft: ComposerDraft,
  destinationIds: string[],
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
    beginGeneration,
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
    mutationFn: async ({ scope, signal }: GenerationRequest) => {
      throwIfAborted(signal);
      requireCurrentQuerySession(scope);
      const idea = body.trim();
      if (!idea) throw new Error("Jot down an idea first");
      if (destinationIds.length === 0) throw new Error("Choose at least one destination");
      const { data, error, response } = await api().POST("/post-builder/generate", {
        signal,
        body: {
          workspace_id: scope.workspaceId,
          idea,
          social_account_ids: destinationIds,
        },
      });
      if (error || !data)
        throw new Error(errorMessage(response, "Could not generate this draft", error));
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
    onSuccess: ({ generated, key, canonical, annotated, textEdits }, { scope, signal }) => {
      if (signal.aborted || !workspaceScopeIsCurrent(scope)) return;
      markEditorDirty(signal);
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
    onError: (error, { scope, signal }) => {
      if (signal.aborted || !workspaceScopeIsCurrent(scope)) return;
      setActionError(plainReason(error));
      void errorHaptic();
    },
  });

  function generate(mode: "automatic" | "manual") {
    autoBuildStarted.current = true;
    const signal = beginGeneration(mode);
    if (signal) generatePost.mutate({ scope: captureScope(), signal });
  }

  const generateOnOpen = useEffectEvent(() => generate("automatic"));
  useEffect(() => {
    if (!buildOnOpen || autoBuildStarted.current || destinationIds.length === 0) return;
    generateOnOpen();
  }, [buildOnOpen, destinationIds.length]);

  return {
    generatePost: {
      pending: generatePost.isPending,
      run: () => generate("manual"),
    },
    statusMessage,
    celebrationTrigger,
  };
}
