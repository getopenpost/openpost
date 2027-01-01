import { gradientSvg, type DitherDirection } from "@openpost/dither/paint";
import { memo, useMemo, useState } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { SvgXml } from "react-native-svg";

import { useNativeTheme } from "@/theme";

/** Whether the workspace theme draws tinted surfaces as dots. Other themes get a flat tint. */
export function useDithered(): boolean {
  return useNativeTheme().manifest.components.decoration === "dither";
}

/**
 * An SVG `<pattern>` whose dots thicken towards `direction`, in two-point cells like the web.
 * Use it to fill a shape of its own, such as the area under a chart line.
 */
export function ditherPattern({
  color,
  direction = "down",
  id,
  length,
}: {
  color: string;
  direction?: DitherDirection;
  id: string;
  length: number;
}): string {
  const size = Math.max(1, Math.ceil(length));
  const across = direction === "left" || direction === "right";
  const strip = gradientSvg({ length: size, ink: color, kind: "button", direction, start: 0 });
  return `<pattern id="${id}" width="${across ? size : 8}" height="${across ? 8 : size}" patternUnits="userSpaceOnUse">${strip}</pattern>`;
}

/**
 * Fills its parent with the theme's tint: dots that thicken towards `direction`, or one flat
 * colour. It sits behind the content, so place it first and give the parent `overflow: "hidden"`.
 */
export const DitherFill = memo(function DitherFill({
  base = 0,
  color,
  direction = "down",
  flatOpacity = 1,
  opacity = 1,
  reach = 1,
  style,
}: {
  /** Opacity of a solid layer under the dots. */
  base?: number;
  color: string;
  direction?: DitherDirection;
  /** Opacity of the flat colour on themes without dots. */
  flatOpacity?: number;
  opacity?: number;
  /** How much of the height the dots fade over, from the dense edge. Vertical directions only. */
  reach?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const dithered = useDithered();
  const [size, setSize] = useState({ height: 0, width: 0 });
  const across = direction === "left" || direction === "right";
  const length = across ? size.width : size.height * reach;
  const xml = useMemo(() => {
    if (!dithered || !length) return "";
    const { height, width } = size;
    const pattern = ditherPattern({ color, direction, id: "d", length });
    const box = across
      ? `width="${width}" height="${height}"`
      : `width="${width}" height="${Math.ceil(length)}"`;
    // A pattern counts from the top of the drawing, so dots that start lower are moved with it.
    const offset = direction === "down" && reach < 1 ? Math.floor(height - length) : 0;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs>${pattern}</defs><g transform="translate(0 ${offset})"><rect ${box} fill="url(#d)"/></g></svg>`;
  }, [across, color, direction, dithered, length, reach, size]);
  return (
    <View
      accessible={false}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      onLayout={({ nativeEvent: { layout } }) => {
        const next = { height: Math.ceil(layout.height), width: Math.ceil(layout.width) };
        setSize((current) =>
          current.height === next.height && current.width === next.width ? current : next,
        );
      }}
      style={[StyleSheet.absoluteFill, { opacity: dithered ? opacity : flatOpacity }, style]}
    >
      {dithered ? (
        <>
          {base > 0 ? (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: color, opacity: base }]} />
          ) : null}
          {xml ? <SvgXml xml={xml} width={size.width} height={size.height} /> : null}
        </>
      ) : (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: color }]} />
      )}
    </View>
  );
});
