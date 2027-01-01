import { memo, useEffect, useMemo, useRef, useState } from "react";
import { I18nManager, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { DitherFill } from "@/components/dither-fill";
import { NativeText } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { useReduceMotion } from "@/components/use-reduce-motion";
import { addDays, weekNumber, weekOf } from "@/lib/calendar";
import { dayFromKey, statusColor } from "@/lib/format";
import { nativeDitherActionMaterial } from "@/theme/action-material";
import { actionPresentation, useNativeTheme } from "@/theme";

const SLIDE = { duration: 240, easing: Easing.out(Easing.cubic) };
const DAY_MAX_WIDTH = 52;
const DAY_HEIGHT = 74;
const WEEKS_AROUND = [-1, 0, 1] as const;

/** The statuses of a day's posts, in the order they go out. */
export type DayStatuses = ReadonlyMap<string, readonly string[]>;

/** One week to pick a day from. Dragging it sideways moves a week, and the chosen day with it. */
export function WeekStrip({
  onSelect,
  selected,
  statuses,
  today,
  weekStart,
}: {
  onSelect: (day: string) => void;
  selected: string;
  statuses: DayStatuses;
  today: string;
  weekStart: number;
}) {
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(DAY_HEIGHT);
  const reduceMotion = useReduceMotion();
  const week = weekNumber(selected, weekStart);
  const [origin] = useState(week);
  // Each week keeps its own place, so a drag can be caught at any moment without a jump.
  const place = useSharedValue(week);
  const held = useSharedValue(week);
  const shown = useRef(week);
  const toEnd = I18nManager.isRTL ? 1 : -1;

  useEffect(() => {
    const near = Math.abs(shown.current - week) === 1;
    shown.current = week;
    place.set(near && !reduceMotion ? withTiming(week, SLIDE) : week);
  }, [place, reduceMotion, week]);

  const shift = (weeks: number) => onSelect(addDays(selected, weeks * 7));
  const drag = Gesture.Pan()
    .enabled(width > 0)
    .activeOffsetX([-14, 14])
    .failOffsetY([-12, 12])
    .onStart(() => {
      held.set(place.get());
    })
    .onUpdate(({ translationX }) => {
      const moved = (toEnd * translationX) / width;
      place.set(held.get() + Math.max(-1, Math.min(1, moved)));
    })
    .onEnd(({ translationX, velocityX }) => {
      const thrown = (toEnd * (translationX + velocityX * 0.15)) / width;
      const step = thrown > 0.35 ? 1 : thrown < -0.35 ? -1 : 0;
      place.set(reduceMotion ? week + step : withTiming(week + step, SLIDE));
      if (step) scheduleOnRN(shift, step);
    })
    .onFinalize((_, finished) => {
      if (!finished) place.set(withTiming(week, SLIDE));
    });

  const sliding = useAnimatedStyle(() => ({
    transform: [{ translateX: toEnd * (place.get() - origin) * width }],
  }));

  return (
    <GestureDetector gesture={drag}>
      <View
        onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
        style={{ overflow: "hidden" }}
      >
        <Animated.View style={[{ height }, sliding]}>
          {WEEKS_AROUND.map((offset) => {
            const chosen = addDays(selected, offset * 7);
            return (
              <View
                key={week + offset}
                accessibilityElementsHidden={offset !== 0}
                importantForAccessibility={offset === 0 ? "auto" : "no-hide-descendants"}
                onLayout={({ nativeEvent }) => setHeight(Math.ceil(nativeEvent.layout.height))}
                style={[styles.week, { start: (week + offset - origin) * width, width }]}
              >
                {weekOf(chosen, weekStart).map((day) => (
                  <Day
                    key={day}
                    day={day}
                    onSelect={onSelect}
                    selected={day === chosen}
                    statuses={statuses.get(day)}
                    today={day === today}
                  />
                ))}
              </View>
            );
          })}
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const Day = memo(function Day({
  day,
  onSelect,
  selected,
  statuses = [],
  today,
}: {
  day: string;
  onSelect: (day: string) => void;
  selected: boolean;
  statuses?: readonly string[];
  today: boolean;
}) {
  const { manifest } = useNativeTheme();
  const { colors, components, shape, typography } = manifest;
  const date = dayFromKey(day);
  const focal = actionPresentation(manifest, "focal");
  const material = useMemo(
    () =>
      selected && components.button === "dither"
        ? nativeDitherActionMaterial(focal, colors.background, { focusColor: colors.focus })
        : undefined,
    [colors, components.button, focal, selected],
  );
  const ink = material?.content ?? focal.content;
  const count = statuses.length === 1 ? "1 post" : `${statuses.length} posts`;
  const fullDate = date.toLocaleDateString("en", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  return (
    <PressableSurface
      accessibilityLabel={`${today ? "Today, " : ""}${fullDate}. ${count}`}
      accessibilityState={{ selected }}
      containerStyle={styles.day}
      haptic={selected ? "none" : "selection"}
      onPress={() => onSelect(day)}
      pressedColor={selected ? focal.pressedContainer : undefined}
      style={{
        alignItems: "center",
        backgroundColor: selected ? focal.container : "transparent",
        borderRadius: shape.medium,
        gap: 4,
        overflow: "hidden",
        paddingBottom: 8,
        paddingTop: 9,
      }}
    >
      {material ? (
        <DitherFill color={material.ink} direction="up" opacity={material.opacity} />
      ) : null}
      <NativeText
        maxFontSizeMultiplier={1.3}
        style={[typography.labelMedium, { color: selected ? ink : colors.onSurfaceVariant }]}
      >
        {date.toLocaleDateString("en", { weekday: "narrow" })}
      </NativeText>
      <NativeText
        maxFontSizeMultiplier={1.3}
        style={[
          typography.titleLarge,
          {
            color: selected ? ink : today ? colors.link : colors.onSurface,
            fontSize: 19,
            fontVariant: ["tabular-nums"],
            lineHeight: 23,
          },
        ]}
      >
        {date.getDate()}
      </NativeText>
      <View style={styles.dots}>
        {statuses.slice(0, 3).map((status, index) => (
          <View
            key={index}
            style={[
              styles.dot,
              {
                backgroundColor: selected
                  ? ink
                  : statusColor(status, colors.status, colors.onSurfaceVariant),
              },
            ]}
          />
        ))}
      </View>
    </PressableSurface>
  );
});

const styles = StyleSheet.create({
  day: { flex: 1, maxWidth: DAY_MAX_WIDTH },
  dot: { borderRadius: 3, height: 6, width: 6 },
  dots: { flexDirection: "row", gap: 3, height: 6 },
  week: { flexDirection: "row", justifyContent: "space-between", position: "absolute", top: 0 },
});
