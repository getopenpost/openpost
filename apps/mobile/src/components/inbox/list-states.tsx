import { useEffect, useState } from "react";
import { View } from "react-native";
import { IconTile, type Tone } from "@/components/icon-tile";
import type { IconRole } from "@/components/role-icon";
import { BodyText, Button, ContentTitle, SectionHeader } from "@/components/ui";
import { NativeText } from "@/components/native-text";
import { COLD_LOAD_DELAY_MS } from "@/lib/query-presentation";
import { cardPresentation, useNativeTheme } from "@/theme";

/** One line for a list with nothing in it, and the one thing that helps. */
export function InboxEmpty({
  action,
  icon,
  title,
  tone = "neutral",
}: {
  action?: { label: string; onPress: () => void };
  icon: IconRole;
  title: string;
  tone?: Tone;
}) {
  const { spacing } = useNativeTheme().manifest;
  return (
    <View style={{ alignItems: "center", gap: spacing.medium, paddingVertical: 56 }}>
      <IconTile icon={icon} size={48} tone={tone} />
      <ContentTitle style={{ textAlign: "center" }}>{title}</ContentTitle>
      {action ? <Button title={action.label} intent="ordinary" onPress={action.onPress} /> : null}
    </View>
  );
}

/** A quiet heading, with how many there are when that is known for certain. */
export function InboxHeading({
  count,
  label,
  onClear,
}: {
  count?: number;
  label: string;
  /** The heading names a filter, and this takes it off. */
  onClear?: () => void;
}) {
  const { colors, typography } = useNativeTheme().manifest;
  return (
    <View style={{ alignItems: "center", flexDirection: "row", justifyContent: "space-between" }}>
      <View style={{ alignItems: "center", flexDirection: "row", flexShrink: 1 }}>
        <SectionHeader label={label} />
        {count ? (
          <NativeText style={[typography.labelLarge, { color: colors.link, marginBottom: 10 }]}>
            {count}
          </NativeText>
        ) : null}
      </View>
      {onClear ? (
        // Level with the heading, whose own space is below it.
        <View style={{ marginBottom: 5, marginTop: -5 }}>
          <Button title="Clear" intent="quiet" onPress={onClear} />
        </View>
      ) : null}
    </View>
  );
}

/** The room the first cards will take, filled in only when the answer is slow. */
export function InboxPlaceholder({ offline }: { offline: boolean }) {
  const { manifest } = useNativeTheme();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timeout = setTimeout(() => setVisible(true), COLD_LOAD_DELAY_MS);
    return () => clearTimeout(timeout);
  }, []);
  const card = cardPresentation(manifest);
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityState={{ busy: true }}
      accessibilityLabel={offline ? "Waiting for a connection" : "Loading Inbox"}
      style={{ gap: 10, opacity: visible ? 1 : 0, paddingTop: 30 }}
    >
      <View style={[card, { height: 142 }]} />
      <View style={[card, { height: 300 }]} />
      {offline ? (
        <BodyText style={{ textAlign: "center" }}>Waiting for a connection.</BodyText>
      ) : null}
    </View>
  );
}
