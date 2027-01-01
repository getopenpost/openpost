import { useMemo } from "react";
import { StyleSheet, View } from "react-native";

import { DitherFill } from "@/components/dither-fill";
import type { NativeThemeManifest, NativeThemeScheme } from "@/theme";

import { manifestFor } from "./scheme-manifest";

const HEIGHT = 190;

/** The app in miniature, in the colours the workspace's theme has in light, in dark, or in both. */
export function SchemePreview({ schemes }: { schemes: readonly NativeThemeScheme[] }) {
  const manifests = useMemo(() => schemes.map(manifestFor), [schemes]);
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: "row", height: HEIGHT }}
    >
      {manifests.map((manifest, index) => (
        // Every part draws the whole page and shows its own side of it.
        <View key={manifest.scheme} style={{ flex: 1, overflow: "hidden" }}>
          <View
            style={{
              flex: 1,
              marginStart: `${-100 * index}%`,
              width: `${100 * manifests.length}%`,
            }}
          >
            <Page manifest={manifest} />
          </View>
        </View>
      ))}
    </View>
  );
}

function Page({ manifest }: { manifest: NativeThemeManifest }) {
  const { colors, decoration, shape } = manifest;
  const [, blue] = decoration.celebration;
  const radius = Math.min(shape.medium, 7);
  const card = {
    backgroundColor: colors.surface,
    borderColor: colors.outline,
    borderRadius: radius,
    borderWidth: StyleSheet.hairlineWidth,
  };
  return (
    <View
      style={{ backgroundColor: colors.background, flex: 1, gap: 8, padding: 10, paddingTop: 14 }}
    >
      <View
        style={{
          backgroundColor: colors.onSurface,
          borderRadius: 3,
          height: 8,
          marginBottom: 2,
          width: "52%",
        }}
      />
      <View
        style={[
          card,
          {
            alignItems: "flex-end",
            flex: 1,
            flexDirection: "row",
            gap: 3,
            overflow: "hidden",
            padding: 7,
          },
        ]}
      >
        {[0.4, 0.65, 0.5, 1].map((height) => (
          <View
            key={height}
            style={{
              backgroundColor: blue,
              borderRadius: 1.5,
              flex: 1,
              height: `${height * 100}%`,
            }}
          />
        ))}
      </View>
      <View style={[card, { gap: 5, padding: 7 }]}>
        <View style={{ backgroundColor: colors.onSurface, borderRadius: 2, height: 4 }} />
        <View
          style={{
            backgroundColor: colors.onSurfaceVariant,
            borderRadius: 2,
            height: 4,
            width: "60%",
          }}
        />
      </View>
      <View
        style={{
          backgroundColor: colors.primary,
          borderRadius: radius,
          height: 20,
          overflow: "hidden",
        }}
      >
        <DitherFill color={colors.onPrimary} direction="up" flatOpacity={0} opacity={0.16} />
      </View>
    </View>
  );
}
