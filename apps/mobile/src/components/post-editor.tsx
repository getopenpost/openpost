import { useMentionSession } from "@/lib/use-mention-session";
import { useNativePostInput } from "@/lib/use-native-post-input";
import { useEffect } from "react";
import { PressableRow } from "./pressable-row";
import { ScrollView, View } from "react-native";
import { useDrawerInputSpace } from "@/components/bottom-drawer";
import { EnrichedTextInput } from "react-native-enriched-html";
import { type PostTextValue } from "@openpost/platform-text/mentions";
import { BodyText, Button } from "@/components/ui";
import { useNativeTheme } from "@/theme";
import type { PendingAttachment } from "@/lib/media";

export function PostEditor({
  value,
  onChange,
  accountId,
  platform,
  accountKind,
  instanceURL,
  workspaceId = "",
  label,
  placeholder,
  onImages,
  disabled = false,
  minHeight = 88,
}: {
  workspaceId?: string;
  value: PostTextValue;
  onChange: (value: PostTextValue) => void;
  accountId?: string;
  platform?: string;
  accountKind?: string;
  instanceURL?: string;
  label: string;
  placeholder: string;
  onImages?: (images: PendingAttachment[], focus: () => void) => void;
  disabled?: boolean;
  minHeight?: number;
}) {
  const reserveInputSpace = useDrawerInputSpace();
  const theme = useNativeTheme();
  const { colors, typography, spacing } = theme.manifest;

  const session = useMentionSession({ accountId, platform, accountKind, workspaceId }, value);
  const { query, setQuery, supported, showingSuggestions, candidates, loading } = session;
  const { input, initial, nativeEvents, insertMention, editorError, clearError } =
    useNativePostInput({
      value,
      onChange,
      onImages,
      platform,
      instanceURL,
      acceptsMention: session.acceptsMention,
      rememberCandidate: session.rememberCandidate,
    });
  const error = editorError ?? session.error;
  useEffect(() => {
    if (!showingSuggestions || disabled) return;
    return () => reserveInputSpace(0);
  }, [showingSuggestions, disabled, reserveInputSpace]);
  return (
    <View style={{ gap: spacing.extraSmall }}>
      <EnrichedTextInput
        ref={input}
        defaultValue={initial}
        accessibilityLabel={label}
        accessible={true}
        editable={!disabled}
        placeholder={placeholder}
        placeholderTextColor={colors.onSurfaceVariant}
        cursorColor={colors.primary}
        selectionColor={colors.primaryContainer}
        mentionIndicators={["@"]}
        linkRegex={null}
        textShortcuts={[]}
        scrollEnabled={false}
        style={{
          minHeight,
          color: colors.onSurface,
          fontSize: typography.bodyLarge.fontSize,
          fontFamily: typography.bodyLarge.fontFamily,
          paddingVertical: spacing.small,
        }}
        htmlStyle={{
          mention: {
            color: colors.primary,
            backgroundColor: colors.primaryContainer,
            textDecorationLine: "none",
          },
        }}
        onStartMention={() => {
          if (supported) setQuery("");
        }}
        onChangeMention={({ text }) => {
          if (supported) setQuery(text);
        }}
        onEndMention={() => setQuery(null)}
        onBlur={() => setQuery(null)}
        {...nativeEvents}
      />
      {supported && platform === "linkedin" ? (
        <BodyText>Type @ followed by the exact company page vanity name.</BodyText>
      ) : null}
      {editorError && query === null ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
          {editorError}
        </BodyText>
      ) : null}
      {showingSuggestions && !disabled ? (
        <View
          onLayout={(event) => reserveInputSpace(event.nativeEvent.layout.height)}
          accessibilityLabel="Mention suggestions"
          style={{ gap: spacing.extraSmall }}
        >
          {loading ? <BodyText accessibilityLiveRegion="polite">Searching…</BodyText> : null}
          {error ? (
            <>
              <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
                {error}
              </BodyText>
              <Button
                title="Try again"
                intent="quiet"
                onPress={() => {
                  clearError();
                  session.retryLookup();
                }}
              />
            </>
          ) : null}
          {!loading && !error && !candidates.length ? (
            <BodyText>No matching accounts</BodyText>
          ) : null}
          <ScrollView
            style={{ maxHeight: 240 }}
            nestedScrollEnabled
            keyboardShouldPersistTaps="handled"
          >
            {candidates.map((candidate) => (
              <PressableRow
                key={candidate.target.id}
                title={candidate.label}
                detail={candidate.detail || undefined}
                tone="link"
                haptic="selection"
                onPress={() => {
                  if (insertMention(candidate)) setQuery(null);
                }}
              />
            ))}
          </ScrollView>
          <Button title="Dismiss suggestions" intent="quiet" onPress={() => setQuery(null)} />
        </View>
      ) : null}
    </View>
  );
}
