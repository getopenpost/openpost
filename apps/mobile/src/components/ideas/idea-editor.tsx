import type { ScratchpadItem } from "@openpost/query-catalog";
import { useState } from "react";
import { useWindowDimensions, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { FormScrollView } from "@/components/form-scroll-view";
import { ideaIsEmpty, postWords } from "@/components/ideas/idea-words";
import { PlanDay } from "@/components/ideas/plan-day";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { BodyText, Button, Card, SectionHeader, TextField } from "@/components/ui";
import { dayFromKey, dayTitle } from "@/lib/format";
import type { ScratchpadInput } from "@/lib/scratchpad";
import { appearanceLayoutPresentation, useNativeTheme } from "@/theme";

/** One idea in full. The note is the large thing; its source, day and ways on sit below. */
export function IdeaEditor({
  busy,
  changedElsewhere,
  dirty,
  error,
  input,
  item,
  onAI,
  onChange,
  onKeepMine,
  onOpenPost,
  onSave,
  onUseTheirs,
  onWrite,
}: {
  busy: boolean;
  /** Someone else saved this idea while it was being edited here. */
  changedElsewhere?: ScratchpadItem;
  dirty: boolean;
  error: string;
  input: ScratchpadInput;
  item?: ScratchpadItem;
  onAI: () => void;
  onChange: (patch: Partial<ScratchpadInput>) => void;
  onKeepMine: () => void;
  onOpenPost: (id: string) => void;
  onSave: () => void;
  onUseTheirs: () => void;
  onWrite: () => void;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const insets = useSafeAreaInsets();
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const [dock, setDock] = useState(0);
  const [picking, setPicking] = useState(false);
  const [sourceOpen, setSourceOpen] = useState(
    Boolean(input.source_url || input.source_author || input.source_excerpt),
  );
  const [separateText] = useState(
    Boolean(input.draft_text?.trim()) && input.draft_text !== input.text,
  );
  const postId = item?.publication_id;
  const files = input.media_ids?.length ?? 0;
  const canWrite = !postId && Boolean(postWords(input));
  const words = [
    typography.bodyLarge,
    {
      backgroundColor: "transparent",
      borderBottomWidth: 0,
      borderWidth: 0,
      fontSize: 21,
      lineHeight: 29,
      paddingHorizontal: 0,
    },
  ];
  const line = [
    typography.bodyLarge,
    { backgroundColor: "transparent", borderBottomWidth: 0, borderWidth: 0, paddingHorizontal: 0 },
  ];
  return (
    <>
      <FormScrollView
        bottomOffset={dock + spacing.large}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: 24,
          paddingBottom: spacing.extraLarge,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
        }}
        style={{ flex: 1 }}
      >
        {changedElsewhere ? (
          <Card style={{ gap: spacing.medium }}>
            <BodyText accessibilityRole="alert" style={{ color: colors.onSurface }}>
              Someone else changed this idea. It now says:
            </BodyText>
            <BodyText selectable numberOfLines={6}>
              {changedElsewhere.text || changedElsewhere.draft_text || "No note"}
            </BodyText>
            <View style={{ flexDirection: stacked ? "column" : "row", gap: spacing.small }}>
              <Button title="Keep mine" intent="ordinary" disabled={busy} onPress={onKeepMine} />
              <Button title="Use theirs" intent="quiet" disabled={busy} onPress={onUseTheirs} />
            </View>
          </Card>
        ) : null}
        <TextField
          accessibilityLabel="Your note"
          autoFocus={!item}
          editable={!busy}
          multiline
          onChangeText={(text) => onChange({ text })}
          placeholder={sourceOpen ? "What caught your eye?" : "Write down a thought"}
          style={[words, { minHeight: 132 }]}
          textAlignVertical="top"
          value={input.text}
        />
        {separateText ? (
          <View>
            <SectionHeader label="Post text" />
            <Card style={{ paddingVertical: spacing.small }}>
              <TextField
                accessibilityLabel="Post text"
                editable={!busy}
                multiline
                onChangeText={(draft_text) => onChange({ draft_text })}
                placeholder="Write the post in your own words"
                style={[line, { minHeight: 92 }]}
                textAlignVertical="top"
                value={input.draft_text}
              />
            </Card>
          </View>
        ) : null}
        {sourceOpen ? (
          <View>
            <SectionHeader label="Source" />
            <RowGroup>
              {(
                [
                  ["source_excerpt", "Quote"],
                  ["source_author", "Author"],
                  ["source_url", "Link"],
                ] as const
              ).map(([field, label]) => (
                <TextField
                  key={field}
                  accessibilityLabel={`Source ${label.toLowerCase()}`}
                  editable={!busy}
                  multiline={field === "source_excerpt"}
                  onChangeText={(value) => onChange({ [field]: value })}
                  placeholder={label}
                  style={[line, { paddingHorizontal: spacing.medium }]}
                  value={input[field]}
                  {...(field === "source_url"
                    ? { autoCapitalize: "none", autoCorrect: false, keyboardType: "url" }
                    : null)}
                />
              ))}
            </RowGroup>
          </View>
        ) : null}
        <RowGroup>
          <PressableRow
            icon="calendar"
            title="Day"
            value={input.planned_date ? dayTitle(dayFromKey(input.planned_date)) : "None"}
            disabled={busy}
            onPress={() => setPicking(true)}
          />
          {sourceOpen ? null : (
            <PressableRow
              icon="link"
              title="Add source"
              disabled={busy}
              onPress={() => setSourceOpen(true)}
            />
          )}
          {input.text?.trim() && !postId ? (
            <PressableRow
              chevron
              icon="sparkles"
              title="Write with AI"
              disabled={busy}
              onPress={onAI}
            />
          ) : null}
        </RowGroup>
        {files ? (
          <BodyText>{`${files} reference ${files === 1 ? "file" : "files"}`}</BodyText>
        ) : null}
      </FormScrollView>
      <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
        <View
          onLayout={(event) => setDock(event.nativeEvent.layout.height)}
          style={{
            backgroundColor: colors.background,
            gap: spacing.small,
            paddingBottom: insets.bottom + spacing.small,
            paddingHorizontal: spacing.large,
            paddingTop: spacing.small,
          }}
        >
          {error && !changedElsewhere ? (
            <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
              {error}
            </BodyText>
          ) : null}
          <View style={{ flexDirection: stacked ? "column" : "row", gap: 10 }}>
            {dirty || !(canWrite || postId) ? (
              <Button
                title="Save"
                intent={canWrite || postId ? "ordinary" : "focal"}
                disabled={busy || !dirty || Boolean(changedElsewhere) || ideaIsEmpty(input)}
                onPress={onSave}
                style={{ flexGrow: 1, minHeight: 52 }}
              />
            ) : null}
            {postId || canWrite ? (
              <Button
                title={postId ? "Open post" : "Write post"}
                intent="focal"
                disabled={Boolean(changedElsewhere)}
                loading={busy}
                onPress={() => (postId ? onOpenPost(postId) : onWrite())}
                style={{ flexGrow: 2, minHeight: 52 }}
              />
            ) : null}
          </View>
        </View>
      </KeyboardStickyView>
      <PlanDay
        day={input.planned_date ?? ""}
        open={picking && !busy}
        onChange={(planned_date) => onChange({ planned_date })}
        onDismiss={() => setPicking(false)}
      />
    </>
  );
}
