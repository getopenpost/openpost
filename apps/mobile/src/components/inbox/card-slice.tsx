import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { cardPresentation, useNativeTheme } from "@/theme";

/** One row of a card whose rows are drawn one by one, so a long list stays a list. */
export function CardSlice({
  children,
  first,
  last,
}: {
  children: ReactNode;
  first: boolean;
  last: boolean;
}) {
  const { manifest } = useNativeTheme();
  const { colors, spacing } = manifest;
  const { backgroundColor, borderColor, borderRadius, borderWidth } = cardPresentation(manifest);
  const top = first ? borderRadius : 0;
  const bottom = last ? borderRadius : 0;
  return (
    <View
      style={{
        backgroundColor,
        borderBottomEndRadius: bottom,
        borderBottomStartRadius: bottom,
        borderBottomWidth: last ? borderWidth : 0,
        borderColor,
        borderEndWidth: borderWidth,
        borderStartWidth: borderWidth,
        borderTopEndRadius: top,
        borderTopStartRadius: top,
        borderTopWidth: first ? borderWidth : 0,
        overflow: "hidden",
      }}
    >
      {children}
      {last ? null : (
        <View
          style={{
            backgroundColor: colors.outline,
            height: StyleSheet.hairlineWidth,
            marginHorizontal: spacing.medium,
          }}
        />
      )}
    </View>
  );
}
