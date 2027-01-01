import type { TrackedLink } from "@openpost/query-catalog";
import { router } from "expo-router";
import { memo } from "react";
import { View } from "react-native";

import { countLabel, metricNumber } from "@/components/analytics-results";
import { Figure } from "@/components/figure";
import { NativeText } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { BodyText, IconButton } from "@/components/ui";
import { linkState, shortLinkLabel } from "@/lib/tracked-links";
import { cardPresentation, useNativeTheme } from "@/theme";

import { ClickBar } from "./click-bars";
import { useCopyLink } from "./use-copy-link";

const STATE_LABEL = { active: "", paused: "Paused", expired: "Expired", archived: "Archived" };

/** One link: its clicks against the busiest one, and its address one tap from the clipboard. */
export const LinkCard = memo(function LinkCard({
  link,
  most,
}: {
  link: TrackedLink;
  /** Clicks of the busiest link in the list. */
  most: number;
}) {
  const { manifest } = useNativeTheme();
  const { colors, typography } = manifest;
  const { copied, copy } = useCopyLink(link.short_url);
  const address = shortLinkLabel(link.short_url);
  const name = link.title || address;
  const state = STATE_LABEL[linkState(link)];
  const detail = link.title ? address : shortLinkLabel(link.destination);
  return (
    <View style={[cardPresentation(manifest), { alignItems: "center", flexDirection: "row" }]}>
      <PressableSurface
        accessibilityLabel={[
          name,
          link.destination,
          `${countLabel(link.clicks, "click", metricNumber)} in 30 days`,
          state,
        ]
          .filter(Boolean)
          .join(", ")}
        accessibilityHint="Opens the click report"
        onPress={() => router.push({ pathname: "/links/[id]", params: { id: link.id } })}
        containerStyle={{ flex: 1, minWidth: 0 }}
        style={{ gap: 8, paddingBottom: 15, paddingStart: 15, paddingTop: 13 }}
      >
        <View style={{ alignItems: "center", flexDirection: "row", gap: 12 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <NativeText
              numberOfLines={2}
              style={[
                typography.labelLarge,
                { color: colors.onSurface, fontSize: 15, lineHeight: 20 },
              ]}
            >
              {name}
            </NativeText>
            <BodyText numberOfLines={1}>{[state, detail].filter(Boolean).join(" · ")}</BodyText>
          </View>
          <Figure size="small" value={metricNumber(link.clicks)} />
        </View>
        <ClickBar share={link.clicks / Math.max(1, most)} />
      </PressableSurface>
      <View style={{ paddingHorizontal: 4 }}>
        <IconButton
          label={copied ? "Copied" : `Copy ${address}`}
          role={copied ? "check" : "link"}
          color={copied ? colors.status.published : colors.onSurfaceVariant}
          onPress={copy}
        />
      </View>
    </View>
  );
});
