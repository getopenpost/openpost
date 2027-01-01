import { memo } from "react";

import { Figure } from "@/components/figure";
import { PressableSurface } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText } from "@/components/ui";
import { dayFromKey, dayTitle, formatTime } from "@/lib/format";
import { openComposer } from "@/lib/open-composer";
import { cardPresentation, useNativeTheme, withAlpha } from "@/theme";

/** A time or a day with nothing on it. Pressing it starts a post for it. */
export const OpenTimeRow = memo(function OpenTimeRow(props: { at: string } | { day: string }) {
  const { manifest } = useNativeTheme();
  const { colors, spacing } = manifest;
  const time = "at" in props ? formatTime(props.at) : "";
  return (
    <PressableSurface
      accessibilityLabel={
        "at" in props
          ? `${time}, free time. Plan a post`
          : `Plan a post, ${dayTitle(dayFromKey(props.day))}`
      }
      onPress={() => openComposer("at" in props ? { at: props.at } : { day: props.day })}
      style={{
        alignItems: "center",
        borderColor: withAlpha(colors.onSurfaceVariant, 0.45),
        borderRadius: cardPresentation(manifest).borderRadius,
        borderStyle: "dashed",
        borderWidth: 1.5,
        flexDirection: "row",
        gap: spacing.medium,
        minHeight: 48,
        paddingHorizontal: 15,
        paddingVertical: 8,
      }}
    >
      {time ? <Figure color={colors.onSurfaceVariant} size="small" value={time} /> : null}
      <BodyText style={{ flex: 1 }}>{time ? "Free time" : "Plan a post"}</BodyText>
      <ThemeIcon role="add" size={20} tintColor={colors.link} />
    </PressableSurface>
  );
});
