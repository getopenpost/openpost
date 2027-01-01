import { useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";

import { BottomDrawer } from "@/components/bottom-drawer";
import { NativeText } from "@/components/native-text";
import type { DayStatuses } from "@/components/posts/week-strip";
import { PressableSurface } from "@/components/pressable-row";
import { Button, ContentTitle, IconButton } from "@/components/ui";
import { calendarWeeks, postsByDay, shiftCalendarMonth, weekOf } from "@/lib/calendar";
import { dayFromKey, dayKey, statusColor } from "@/lib/format";
import { useCalendarPublications } from "@/lib/queries";
import { useNativeTheme } from "@/theme";

/** A month at a glance, to jump to a day further away than a few weeks. */
export function MonthSheet({
  onDismiss,
  onSelect,
  selected,
  weekStart,
}: {
  onDismiss: () => void;
  onSelect: (day: string) => void;
  selected: string;
  weekStart: number;
}) {
  const { spacing, colors, typography } = useNativeTheme().manifest;
  const [month, setMonth] = useState(() => {
    const date = dayFromKey(selected);
    return new Date(date.getFullYear(), date.getMonth(), 1);
  });
  const today = dayKey(new Date());
  const posts = useCalendarPublications(
    month.toISOString(),
    shiftCalendarMonth(month, 1).toISOString(),
  );
  const statuses: DayStatuses = useMemo(
    () =>
      new Map(
        [...postsByDay(posts.data ?? [])].map(([day, items]) => [
          day,
          items.map(({ post }) => post.status),
        ]),
      ),
    [posts.data],
  );
  const weeks = useMemo(() => calendarWeeks(month, weekStart), [month, weekStart]);
  const shift = (months: number) => setMonth((current) => shiftCalendarMonth(current, months));
  const choose = (day: string) => {
    onSelect(day);
    onDismiss();
  };
  return (
    <BottomDrawer compact open title="Go to a day" onDismiss={onDismiss}>
      <View style={{ alignItems: "center", flexDirection: "row", gap: spacing.small }}>
        <ContentTitle accessibilityLiveRegion="polite" style={{ flex: 1 }}>
          {month.toLocaleDateString("en", { month: "long", year: "numeric" })}
        </ContentTitle>
        <IconButton label="Previous month" role="back" onPress={() => shift(-1)} />
        <IconButton label="Next month" role="next" onPress={() => shift(1)} />
      </View>
      <View>
        <View style={styles.week}>
          {weekOf(today, weekStart).map((day) => (
            <NativeText
              key={day}
              accessibilityElementsHidden
              importantForAccessibility="no"
              maxFontSizeMultiplier={1.3}
              style={[typography.labelMedium, styles.letter, { color: colors.onSurfaceVariant }]}
            >
              {dayFromKey(day).toLocaleDateString("en", { weekday: "narrow" })}
            </NativeText>
          ))}
        </View>
        {/* Always six rows, so the arrows stay under the finger from month to month. */}
        {Array.from({ length: 6 }, (_, row) => (
          <View key={row} style={[styles.week, { minHeight: 48 }]}>
            {(weeks[row] ?? []).map((date, index) =>
              date ? (
                <MonthDay
                  key={index}
                  date={date}
                  onSelect={choose}
                  selected={dayKey(date) === selected}
                  statuses={statuses.get(dayKey(date))}
                  today={dayKey(date) === today}
                />
              ) : (
                <View key={index} style={styles.day} />
              ),
            )}
          </View>
        ))}
      </View>
      {selected === today ? null : (
        <Button title="Today" intent="ordinary" onPress={() => choose(today)} />
      )}
    </BottomDrawer>
  );
}

function MonthDay({
  date,
  onSelect,
  selected,
  statuses = [],
  today,
}: {
  date: Date;
  onSelect: (day: string) => void;
  selected: boolean;
  statuses?: readonly string[];
  today: boolean;
}) {
  const { colors, shape, typography } = useNativeTheme().manifest;
  const label = date.toLocaleDateString("en", { weekday: "long", month: "long", day: "numeric" });
  const count = statuses.length === 1 ? "1 post" : `${statuses.length} posts`;
  const color = selected ? colors.onPrimary : today ? colors.link : colors.onSurface;
  return (
    <PressableSurface
      accessibilityLabel={`${today ? "Today, " : ""}${label}. ${count}`}
      accessibilityState={{ selected }}
      containerStyle={styles.day}
      haptic="selection"
      onPress={() => onSelect(dayKey(date))}
      pressedColor={selected ? colors.primary : undefined}
      style={{
        alignItems: "center",
        backgroundColor: selected ? colors.primary : "transparent",
        borderRadius: shape.medium,
        gap: 4,
      }}
    >
      <NativeText maxFontSizeMultiplier={1.3} style={[typography.bodyLarge, { color }]}>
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
                  ? color
                  : statusColor(status, colors.status, colors.onSurfaceVariant),
              },
            ]}
          />
        ))}
      </View>
    </PressableSurface>
  );
}

const styles = StyleSheet.create({
  day: { flex: 1 },
  dot: { borderRadius: 2.5, height: 5, width: 5 },
  dots: { flexDirection: "row", gap: 2, height: 5 },
  letter: { flex: 1, textAlign: "center" },
  week: { flexDirection: "row" },
});
