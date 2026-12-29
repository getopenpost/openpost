import { useEffect, useRef, useState } from "react";
import { I18nManager, View, type LayoutRectangle } from "react-native";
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
import { NATIVE_CONTROL_METRICS, useNativeTheme } from "@/theme";

const SLIDE_TIMING = { duration: 190, easing: Easing.out(Easing.cubic) };
const UNDERLINE_HEIGHT = 2;

type SegmentsVariant = "pill" | "underline";

/**
 * Secondary filters stay quiet so filled actions keep the visual weight. Use the
 * underline for a status filter that sits below a row of pills.
 */
export function Segments<T extends string>({
  values,
  selected,
  onSelect,
  variant = "pill",
  stacked = false,
  accessibilityHint,
}: {
  values: readonly { value: T; label: string; detail?: string | null }[];
  /** Display a value next to each label on its own row at large text sizes. */
  stacked?: boolean;
  accessibilityHint?: string;
  selected: T;
  onSelect: (value: T) => void;
  variant?: SegmentsVariant;
}) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const [frames, setFrames] = useState<Readonly<Record<string, LayoutRectangle>>>({});
  const pill = variant === "pill";
  const detailed = values.some(({ detail }) => detail !== undefined);
  const selectedFrame = values.some(({ value }) => value === selected)
    ? frames[selected]
    : undefined;

  function measure(value: T, next: LayoutRectangle) {
    setFrames((current) =>
      sameFrame(current[value], next) ? current : { ...current, [value]: next },
    );
  }

  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        gap: detailed ? 0 : spacing.small,
        maxWidth: "100%",
      }}
    >
      {selectedFrame ? (
        <SlidingIndicator
          color={pill ? colors.primaryContainer : colors.primary}
          frame={selectedFrame}
          radius={pill ? shape.medium : UNDERLINE_HEIGHT / 2}
          selected={selected}
          variant={variant}
        />
      ) : null}
      {values.map(({ value, label, detail }) => {
        const active = selected === value;
        return (
          <DitherPressable
            key={value}
            radius={shape.medium}
            focusColor={colors.focus}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={label}
            accessibilityHint={accessibilityHint}
            accessibilityValue={detail === undefined ? undefined : { text: detail ?? "No data" }}
            onLayout={(event) => measure(value, event.nativeEvent.layout)}
            onPress={() => {
              if (!active) void selectionHaptic();
              onSelect(value);
            }}
            style={({ pressed }) => ({
              alignItems: "center",
              backgroundColor: pressed && !active ? colors.surfaceContainer : "transparent",
              borderColor: pill && !active ? colors.outlineVariant : "transparent",
              borderRadius: shape.medium,
              borderWidth: pill ? 1 : 0,
              flexGrow: pill || detailed ? 1 : 0,
              justifyContent: stacked ? "space-between" : "center",
              ...(detailed && {
                flexBasis: stacked ? "100%" : 0,
                flexDirection: stacked ? "row" : "column",
                flexWrap: stacked ? "wrap" : "nowrap",
                paddingVertical: spacing.small,
                gap: spacing.extraSmall,
              }),
              maxWidth: "100%",
              minHeight: NATIVE_CONTROL_METRICS.buttonMinHeight,
              minWidth: NATIVE_CONTROL_METRICS.buttonMinHeight,
              paddingHorizontal:
                pill || stacked ? spacing.small : detailed ? 0 : spacing.extraSmall,
            })}
          >
            <Text
              style={[
                typography.labelLarge,
                {
                  color: !active
                    ? colors.onSurfaceVariant
                    : pill
                      ? colors.onPrimaryContainer
                      : colors.onSurface,
                  textAlign: "center",
                  maxWidth: "100%",
                },
              ]}
            >
              {label}
            </Text>
            {detail !== undefined ? (
              <Text
                style={[
                  stacked ? typography.titleMedium : typography.headlineLarge,
                  {
                    color: colors.onSurface,
                    fontVariant: ["tabular-nums"],
                    maxWidth: "100%",
                  },
                ]}
              >
                {detail ?? "–"}
              </Text>
            ) : null}
          </DitherPressable>
        );
      })}
    </View>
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
