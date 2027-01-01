import type { ScratchpadItem } from "@openpost/query-catalog";
import { memo } from "react";
import { useWindowDimensions, View } from "react-native";

import { postWords } from "@/components/ideas/idea-words";
import { sentenceCase } from "@/components/analytics-results";
import { NativeText } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText } from "@/components/ui";
import { dayFromKey, dayTitle, relativeTime } from "@/lib/format";
import { appearanceLayoutPresentation, cardPresentation, useNativeTheme } from "@/theme";

/** One thought: its words, where it came from, and the way to make it a post. */
export const IdeaCard = memo(function IdeaCard({
  disabled,
  item,
  onOpen,
  onWrite,
}: {
  disabled: boolean;
  item: ScratchpadItem;
  onOpen: (item: ScratchpadItem) => void;
  /** Starts the post, or opens the one it already has. */
  onWrite: (item: ScratchpadItem) => void;
}) {
  const { manifest } = useNativeTheme();
  const { colors, spacing, typography } = manifest;
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const card = cardPresentation(manifest);
  const quote = item.source_excerpt ? `“${item.source_excerpt}”` : "";
  const main =
    item.text || item.draft_text || quote || item.source_url || item.source_author || "Files only";
  const source = [item.source_author, item.source_url].find((value) => value && value !== main);
  const files = item.media_ids?.length ?? 0;
  const detail = [
    item.planned_date
      ? dayTitle(dayFromKey(item.planned_date))
      : sentenceCase(relativeTime(item.created_at)),
    files ? `${files} ${files === 1 ? "file" : "files"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const action = item.publication_id ? "Open post" : postWords(item) ? "Write post" : "";
  return (
    <View style={[card, { shadowOffset: { height: 4, width: 0 } }]}>
      <PressableSurface
        accessibilityHint="Opens it for editing"
        accessibilityLabel={[main, main === quote ? "" : quote, source, detail]
          .filter(Boolean)
          .join(", ")}
        disabled={disabled}
        haptic="selection"
        onPress={() => onOpen(item)}
        style={{
          borderRadius: card.borderRadius,
          gap: 6,
          paddingBottom: 4,
          paddingHorizontal: 15,
          paddingTop: 14,
        }}
      >
        <NativeText
          numberOfLines={5}
          style={[typography.bodyLarge, { color: colors.onSurface, fontSize: 15 }]}
        >
          {main}
        </NativeText>
        {quote && main !== quote ? <BodyText numberOfLines={2}>{quote}</BodyText> : null}
        {source ? <BodyText numberOfLines={1}>{source}</BodyText> : null}
      </PressableSurface>
      <View
        style={{
          alignItems: stacked ? "flex-start" : "center",
          flexDirection: stacked ? "column" : "row",
          justifyContent: "space-between",
          minHeight: 44,
          paddingStart: 15,
        }}
      >
        <BodyText accessible={false} accessibilityElementsHidden style={{ flexShrink: 1 }}>
          {detail}
        </BodyText>
        {action ? (
          <PressableSurface
            accessibilityLabel={`${action}, ${main}`}
            containerStyle={stacked ? { marginStart: -15 } : undefined}
            disabled={disabled}
            onPress={() => onWrite(item)}
            style={{
              alignItems: "center",
              flexDirection: "row",
              gap: spacing.small,
              paddingHorizontal: 15,
            }}
          >
            <ThemeIcon
              role={item.publication_id ? "next" : "compose"}
              size={17}
              tintColor={colors.onSurface}
            />
            <NativeText style={[typography.labelLarge, { color: colors.onSurface }]}>
              {action}
            </NativeText>
          </PressableSurface>
        ) : null}
      </View>
    </View>
  );
});
