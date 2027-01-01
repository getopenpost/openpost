import { useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";
import type { EnrichedTextInput, EnrichedTextInputInstance } from "react-native-enriched-html";
import type { PostTextValue, MentionCandidate } from "@openpost/platform-text/mentions";
import { nativePostHTML, nativePostValue, nativePostTextChange } from "@/lib/post-editor-value";
import type { PendingAttachment } from "@/lib/media";
import type { useMentionSession } from "./use-mention-session";

type NativeEvents = Pick<
  ComponentProps<typeof EnrichedTextInput>,
  "onChangeSelection" | "onChangeText" | "onChangeHtml" | "onPasteImages"
>;

const shown = (value: PostTextValue) =>
  JSON.stringify({ body: value.body, mentions: value.mentions ?? [] });

export function useNativePostInput({
  value,
  onChange,
  onImages,
  platform,
  instanceURL,
  acceptsMention,
  rememberCandidate,
}: {
  value: PostTextValue;
  onChange: (value: PostTextValue) => void;
  onImages?: (images: PendingAttachment[], focus: () => void) => void;
  platform?: string;
  instanceURL?: string;
} & Pick<ReturnType<typeof useMentionSession>, "acceptsMention" | "rememberCandidate">) {
  const input = useRef<EnrichedTextInputInstance>(null);
  const emitted = useRef(value);
  const confirmed = useRef(value);
  const [initial] = useState(() => nativePostHTML(value));
  const plain = useRef(value.body);
  const selection = useRef({ start: 0, end: 0 });
  const [editorError, setEditorError] = useState<string | null>(null);
  /** What the editor sent that has not come back as `value` yet, oldest first. */
  const sent = useRef<string[]>([]);
  function emit(next: PostTextValue) {
    if (JSON.stringify(emitted.current) === JSON.stringify(next)) return;
    emitted.current = next;
    sent.current.push(shown(next));
    onChange(next);
  }
  useEffect(() => {
    const own = sent.current.indexOf(shown(value));
    sent.current = own < 0 ? [] : sent.current.slice(own + 1);
    // Newer letters are on their way, and writing these older ones back would erase them.
    if (sent.current.length) return;
    const sameVisual = shown(value) === shown(emitted.current);
    emitted.current = value;
    confirmed.current = value;
    plain.current = value.body;
    if (!sameVisual) input.current?.setValue(nativePostHTML(value));
  }, [value]);

  const nativeEvents: NativeEvents = {
    onChangeSelection: ({ nativeEvent }) => {
      selection.current = {
        start: nativeEvent.start,
        end: nativeEvent.end,
      };
    },
    onChangeText: ({ nativeEvent }) => {
      plain.current = nativeEvent.value;
      const next = nativePostTextChange(emitted.current, nativeEvent.value);
      emit(next);
    },
    onChangeHtml: ({ nativeEvent }) => {
      try {
        const parsed = nativePostValue(nativeEvent.value, plain.current, {
          platform,
          authority: instanceURL,
        });
        if (!parsed.mentions.every(acceptsMention)) throw new Error("unknown_mention");
        const authored =
          parsed.mentions.length > 0 || emitted.current.mentions !== undefined
            ? parsed
            : { body: parsed.body };
        confirmed.current = authored;
        emit(authored);
        setEditorError(null);
        if (/<(?!\/?(?:html|p|br|mention)(?:[\s>\/]))[A-Za-z]/i.test(nativeEvent.value)) {
          input.current?.setValue(nativePostHTML(parsed));
          input.current?.setSelection(selection.current.start, selection.current.end);
        }
      } catch (error) {
        const before = confirmed.current;
        plain.current = before.body;
        emit(before);
        input.current?.setValue(nativePostHTML(before));
        setEditorError(
          error instanceof Error && error.message === "mention_limit"
            ? "A post can include at most 50 selected mentions."
            : "Choose mentions for this account, or paste plain text.",
        );
      }
    },
    onPasteImages: ({ nativeEvent }) => {
      if (!onImages) return;
      const images = nativeEvent.images.map((image, index) => ({
        localId: `paste-${Date.now()}-${index}`,
        uri: image.uri,
        mimeType: image.type || "image/png",
        filename: `pasted-image-${index}.png`,
        size: null,
      }));
      onImages(images, () => input.current?.focus());
    },
  };

  function insertMention(candidate: MentionCandidate): boolean {
    if ((emitted.current.mentions?.length ?? 0) >= 50) {
      setEditorError("A post can include at most 50 selected mentions.");
      return false;
    }
    rememberCandidate(candidate);
    input.current?.setMention("@", candidate.label, {
      identity: encodeURIComponent(JSON.stringify(candidate.target)),
    });
    return true;
  }

  return {
    input,
    initial,
    nativeEvents,
    insertMention,
    editorError,
    clearError: () => setEditorError(null),
  };
}
