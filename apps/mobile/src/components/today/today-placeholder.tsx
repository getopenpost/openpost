import { useEffect, useState } from "react";
import { View } from "react-native";

import { BodyText } from "@/components/ui";
import { COLD_LOAD_DELAY_MS } from "@/lib/query-presentation";
import { cardPresentation, useNativeTheme } from "@/theme";

import { WEEK_CARD_HEIGHT } from "./week-cards";

/** The room the first cards will take, filled in only when the answer is slow. */
export function TodayPlaceholder({ offline }: { offline: boolean }) {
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
      accessibilityLabel={offline ? "Waiting for a connection" : "Loading your day"}
      style={{ gap: 24, opacity: visible ? 1 : 0 }}
    >
      <View style={{ flexDirection: "row", gap: 12 }}>
        <View style={[card, { flex: 1, height: WEEK_CARD_HEIGHT }]} />
        <View style={[card, { flex: 1, height: WEEK_CARD_HEIGHT }]} />
      </View>
      <View style={[card, { height: 232, marginTop: 30 }]} />
      {offline ? (
        <BodyText style={{ textAlign: "center" }}>Waiting for a connection.</BodyText>
      ) : null}
    </View>
  );
}
