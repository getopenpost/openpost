import { useEffect, useRef, useState } from "react";
import {
  I18nManager,
  ScrollView,
  useWindowDimensions,
  View,
  type LayoutRectangle,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { DitherPressable } from "@/components/dither-pressable";
import { NativeText as Text } from "@/components/native-text";
import { useReduceMotion } from "@/components/use-reduce-motion";
import { selectionHaptic } from "@/lib/haptics";
import { NATIVE_CONTROL_METRICS, useNativeTheme, withAlpha } from "@/theme";

const SLIDE_TIMING = { duration: 190, easing: Easing.out(Easing.cubic) };
const UNDERLINE_HEIGHT = 2;
const TRACK_INSET = 3;
/** Above this text size the labels of a switch no longer fit side by side. */
const WRAP_FONT_SCALE = 1.35;

type SegmentsVariant = "pill" | "underline";

/**
 * `pill` is one switch with equal parts, for two to four views of a page. Use
 * the underline for a filter below it: one quiet line that scrolls sideways
 * instead of wrapping.
 */
export function Segments<T extends string>({
  values,
  selected,
  onSelect,
  variant = "pill",
}: {
  values: readonly { value: T; label: string }[];
  selected: T;
  onSelect: (value: T) => void;
  variant?: SegmentsVariant;
}) {
  const theme = useNativeTheme();
  const { colors, shape, spacing, typography } = theme.manifest;
  // Neutral, so the accent is left for the page's one action.
  const selectedSurface =
    theme.effectiveScheme === "dark" ? withAlpha(colors.onSurface, 0.14) : colors.surface;
  const [frames, setFrames] = useState<Readonly<Record<string, LayoutRectangle>>>({});
  const pill = variant === "pill";
  const wrap = useWindowDimensions().fontScale > WRAP_FONT_SCALE;
  const selectedFrame = values.some(({ value }) => value === selected)
    ? frames[selected]
    : undefined;

  function measure(value: T, next: LayoutRectangle) {
    setFrames((current) =>
      sameFrame(current[value], next) ? current : { ...current, [value]: next },
    );
  }

  const radius = pill ? Math.max(shape.medium - TRACK_INSET, 0) : shape.medium;
  const tabs = (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        flexWrap: pill && wrap ? "wrap" : "nowrap",
        gap: pill ? 0 : spacing.small,
        ...(pill && {
          backgroundColor: colors.surfaceContainer,
          borderRadius: shape.medium,
          padding: TRACK_INSET,
        }),
      }}
    >
      {selectedFrame ? (
        <SlidingIndicator
          color={pill ? selectedSurface : colors.primary}
          frame={selectedFrame}
          radius={pill ? radius : UNDERLINE_HEIGHT / 2}
          selected={selected}
          variant={variant}
        />
      ) : null}
      {values.map(({ value, label }) => {
        const active = selected === value;
        return (
          <DitherPressable
            key={value}
            radius={radius}
            hitSlop={pill ? { top: TRACK_INSET, bottom: TRACK_INSET } : undefined}
            focusColor={colors.focus}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={label}
            onLayout={(event) => measure(value, event.nativeEvent.layout)}
            onPress={() => {
              if (!active) void selectionHaptic();
              onSelect(value);
            }}
            style={({ pressed }) => ({
              alignItems: "center",
              backgroundColor:
                pill && active && !selectedFrame
                  ? // Until the sliding highlight knows where to sit, the first frame draws it here.
                    selectedSurface
                  : pressed && !active
                    ? pill
                      ? colors.surfaceContainerHigh
                      : colors.surfaceContainer
                    : "transparent",
              borderRadius: radius,
              flexBasis: pill && !wrap ? 0 : "auto",
              flexGrow: pill ? 1 : 0,
              justifyContent: "center",
              maxWidth: "100%",
              minHeight: NATIVE_CONTROL_METRICS.buttonMinHeight - (pill ? 2 * TRACK_INSET : 0),
              minWidth: NATIVE_CONTROL_METRICS.buttonMinHeight,
              paddingHorizontal: pill ? spacing.small : spacing.extraSmall,
            })}
          >
            <Text
              numberOfLines={wrap ? undefined : 1}
              style={[
                typography.labelLarge,
                {
                  color: !active ? colors.onSurfaceVariant : colors.onSurface,
                  textAlign: "center",
                  maxWidth: "100%",
                },
              ]}
            >
              {label}
            </Text>
          </DitherPressable>
        );
      })}
    </View>
  );
  if (pill) return tabs;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0, flexShrink: 1 }}
    >
      {tabs}
    </ScrollView>
  );
}

function sameFrame(left: LayoutRectangle | undefined, right: LayoutRectangle) {
  return (
    left !== undefined &&
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

/** Mounts in place, then slides only when the selection changes. A new layout never animates. */
function SlidingIndicator({
  color,
  frame,
  radius,
  selected,
  variant,
}: {
  color: string;
  frame: LayoutRectangle;
  radius: number;
  selected: string;
  variant: SegmentsVariant;
}) {
  const reduceMotion = useReduceMotion();
  const x = useSharedValue(frame.x);
  const y = useSharedValue(frame.y);
  const width = useSharedValue(frame.width);
  const height = useSharedValue(frame.height);
  const shown = useRef(selected);
  useEffect(() => {
    const slide = shown.current !== selected && !reduceMotion;
    shown.current = selected;
    for (const [value, target] of [
      [x, frame.x],
      [y, frame.y],
      [width, frame.width],
      [height, frame.height],
    ] as const) {
      value.set(slide ? withTiming(target, SLIDE_TIMING) : target);
    }
  }, [frame, height, reduceMotion, selected, width, x, y]);
  // Out of the layout flow and childless, so resizing it lays out nothing else.
  const style = useAnimatedStyle(() =>
    variant === "underline"
      ? {
          height: UNDERLINE_HEIGHT,
          transform: [
            { translateX: x.get() },
            { translateY: y.get() + height.get() - UNDERLINE_HEIGHT },
          ],
          width: width.get(),
        }
      : {
          height: height.get(),
          transform: [{ translateX: x.get() }, { translateY: y.get() }],
          width: width.get(),
        },
  );
  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[
        {
          backgroundColor: color,
          borderRadius: radius,
          // onLayout returns a physical x; anchor the translation at the physical left.
          ...(I18nManager?.isRTL ? { end: 0 } : { start: 0 }),
          position: "absolute",
          top: 0,
        },
        style,
      ]}
    />
  );
}
