import { readMentionMetadata } from "@openpost/platform-text/mentions";
import { StyleSheet, View } from "react-native";

import { PostEditor, type PostEditorHandle } from "@/components/post-editor";
import type { ComposerAttachments } from "@/lib/composer/attachments";
import type { ComposerDraft } from "@/lib/composer/use-composer-draft";
import { recordNativeFirstComposition } from "@/lib/telemetry/composition";
import { useNativeTheme } from "@/theme";

/** The words every account shares, and the rest of the thread when there is one. */
export function SharedText({
  autoFocus,
  disabled,
  draft,
  editor,
  media,
}: {
  autoFocus: boolean;
  disabled: boolean;
  draft: ComposerDraft;
  editor: React.Ref<PostEditorHandle>;
  media: ComposerAttachments;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const { snapshot, body, setBody, canonicalTextEdits, setCanonicalTextEdits, markEditorDirty } =
    draft;
  const segments = snapshot.segments ?? [];
  const firstKey = segments[0]?.id ?? "first";
  return (
    <View style={{ gap: spacing.medium }}>
      <PostEditor
        large
        autoFocus={autoFocus}
        handle={editor}
        disabled={disabled}
        workspaceId={snapshot.workspace_id}
        value={
          canonicalTextEdits[firstKey] ?? {
            body,
            mentions: readMentionMetadata(body, segments[0]?.settings?.mentions)?.spans,
          }
        }
        onChange={(value) => {
          markEditorDirty();
          setBody(value.body);
          setCanonicalTextEdits((current) => ({ ...current, [firstKey]: value }));
          if (value.body.trim()) void recordNativeFirstComposition("text");
        }}
        label="Post text"
        minHeight={segments.length > 1 || draft.attachments.length ? 88 : 160}
        placeholder="What do you want to say?"
        onImages={(images, focus) => media.appendAttachments(images, focus)}
      />
      {segments.slice(1).map((segment, index) => (
        <View
          key={segment.id}
          style={{
            borderTopColor: colors.outline,
            borderTopWidth: StyleSheet.hairlineWidth,
            paddingTop: spacing.small,
          }}
        >
          <PostEditor
            large
            disabled={disabled}
            workspaceId={snapshot.workspace_id}
            label={`Post text ${index + 2}`}
            placeholder="Add to the thread"
            value={
              canonicalTextEdits[segment.id] ?? {
                body: segment.body,
                mentions: readMentionMetadata(segment.body, segment.settings?.mentions)?.spans,
              }
            }
            onChange={(value) => {
              markEditorDirty();
              setCanonicalTextEdits((current) => ({ ...current, [segment.id]: value }));
            }}
          />
        </View>
      ))}
    </View>
  );
}
