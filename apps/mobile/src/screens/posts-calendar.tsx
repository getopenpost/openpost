import { NativeText as Text } from "@/components/native-text";
import { router } from "expo-router";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";

import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { DitherPressable } from "@/components/dither-pressable";
import { useReduceMotion } from "@/components/use-reduce-motion";
import { selectionHaptic } from "@/lib/haptics";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { Button, ContentSection, ContentTitle, IconButton } from "@/components/ui";
import { DitherPanel } from "@/components/dither-panel";
import { PublicationRow } from "@/components/publication-row";
import type { PublicationListItem } from "@/lib/queries";
import { calendarWeeks, shiftCalendarMonth } from "@/lib/calendar";
import { calendarOccurrence, dayKey, statusColor } from "@/lib/format";
import { useCalendarPublications } from "@/lib/queries";
import { useNativeTheme } from "@/theme";

const WEEKDAYS = [
  ["S", "Sunday"],
  ["M", "Monday"],
  ["T", "Tuesday"],
  ["W", "Wednesday"],
  ["T", "Thursday"],
  ["F", "Friday"],
  ["S", "Saturday"],
] as const;

function dateLabel(date: Date) {
  return date.toLocaleDateString("en", { weekday: "long", month: "long", day: "numeric" });
}

export default function CalendarScreen({ canEdit }: { canEdit: boolean }) {
  const theme = useNativeTheme();
  const { width, fontScale } = useWindowDimensions();
  const { colors, shape, spacing, typography } = theme.manifest;
  const daySize = Math.max(36, typography.bodyMedium.lineHeight * fontScale + 8);
  const gridMinWidth = WEEKDAYS.length * (daySize + 8);
  const narrow =
    width < gridMinWidth + 2 * (spacing.large + spacing.small + StyleSheet.hairlineWidth);
  const stackedMonthControls = narrow || fontScale >= 1.3;
  const today = dayKey(new Date());
  const [selectedDate, setSelectedDate] = useState(() => new Date());
  const month = useMemo(
    () => new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1),
    [selectedDate],
  );
  const selectedDay = dayKey(selectedDate);

  const reduceMotion = useReduceMotion();
  const previousDay = useRef(selectedDay);
  const highlight = useSharedValue(1);
  useLayoutEffect(() => {
    if (!reduceMotion && previousDay.current !== selectedDay) {
      highlight.set(0);
      highlight.set(withTiming(1, { duration: 150, easing: Easing.out(Easing.cubic) }));
    } else {
      highlight.set(1);
    }
    previousDay.current = selectedDay;
  }, [highlight, reduceMotion, selectedDay]);
  const highlightStyle = useAnimatedStyle(() => ({
    transform: [{ scale: 0.9 + highlight.get() * 0.1 }],
    opacity: 0.8 + highlight.get() * 0.2,
  }));

  const monthStart = month;
  const monthEnd = new Date(month.getFullYear(), month.getMonth() + 1, 1);
  const publications = useCalendarPublications(monthStart.toISOString(), monthEnd.toISOString());

  const byDay = useMemo(() => {
    const map = new Map<string, { publication: PublicationListItem; time: Date }[]>();
    for (const publication of publications.data ?? []) {
      const date = calendarOccurrence(publication);
      if (!date) continue;
      const key = dayKey(date);
      const list = map.get(key) ?? [];
      list.push({
        publication,
        time: date,
      });
      map.set(key, list);
    }
    for (const items of map.values()) items.sort((a, b) => a.time.getTime() - b.time.getTime());
    return map;
  }, [publications.data]);

  const weeks = useMemo(() => calendarWeeks(month), [month]);

  const selectedItems = byDay.get(selectedDay) ?? [];
  const hasData = publications.data !== undefined;
  const coldPending = !hasData && publications.isPending;

  function shiftMonth(delta: number) {
    setSelectedDate((current) => shiftCalendarMonth(current, delta));
  }

  return (
    <ScrollView
      contentContainerStyle={[
        styles.content,
        {
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.doubleExtraLarge + spacing.large,
        },
      ]}
      refreshControl={
        <RefreshControl
          refreshing={publications.isRefetching}
          onRefresh={() => void publications.refetch()}
          tintColor={colors.onSurfaceVariant}
        />
      }
    >
      <DelayedQueryPlaceholder
        pending={coldPending}
        shape="calendar"
        offline={publications.fetchStatus === "paused"}
      />
      {publications.isError && !hasData ? (
        <InitialQueryError
          title="Could not load calendar"
          message={
            publications.error instanceof Error
              ? publications.error.message
              : "Check your connection and try again."
          }
          retry={() => void publications.refetch()}
        />
      ) : null}
      {publications.isError && hasData ? (
        <QueryNotice
          message="Could not refresh the calendar."
          retry={() => void publications.refetch()}
        />
      ) : null}
      {hasData && publications.fetchStatus === "paused" ? (
        <QueryNotice message="You are offline. Calendar entries may be out of date." offline />
      ) : null}

      {hasData ? (
        <>
          <DitherPanel
            style={{
              marginHorizontal: narrow ? spacing.extraSmall - spacing.large : 0,
              paddingHorizontal: narrow ? 0 : spacing.small,
              paddingVertical: spacing.small,
              gap: spacing.small,
            }}
          >
            <View
              style={[
                styles.header,
                narrow && { paddingHorizontal: spacing.small },
                stackedMonthControls && {
                  flexDirection: "column",
                  alignItems: "flex-start",
                  gap: spacing.small,
                },
              ]}
            >
              <ContentTitle style={[styles.title, stackedMonthControls && { flex: 0 }]}>
                {month.toLocaleDateString("en", {
                  month: "long",
                  year: "numeric",
                })}
              </ContentTitle>
              <View style={[styles.nav, { gap: spacing.extraSmall }]}>
                <IconButton
                  label="Previous month"
                  role="back"
                  color={colors.primary}
                  onPress={() => shiftMonth(-1)}
                />
                <Button
                  title="Today"
                  intent="ordinary"
                  style={{ paddingHorizontal: spacing.medium }}
                  onPress={() => setSelectedDate(new Date())}
                />
                <IconButton
                  label="Next month"
                  role="next"
                  color={colors.primary}
                  onPress={() => shiftMonth(1)}
                />
              </View>
            </View>

            <ScrollView horizontal contentContainerStyle={{ flexGrow: 1 }}>
              <View
                style={{
                  flexGrow: 1,
                  minWidth: gridMinWidth,
                }}
              >
                <View style={styles.weekdays}>
                  {WEEKDAYS.map(([shortLabel, label], index) => (
                    <Text
                      accessibilityLabel={label}
                      key={`${shortLabel}-${index}`}
                      style={[
                        styles.weekday,
                        typography.labelMedium,
                        { color: colors.onSurfaceVariant },
                      ]}
                    >
                      {shortLabel}
                    </Text>
                  ))}
                </View>

                <View style={styles.grid}>
                  {weeks.map((week, weekIndex) => (
                    <View key={`week-${weekIndex}`} style={styles.weekRow}>
                      {week.map((date, dayIndex) => {
                        if (!date) {
                          return (
                            <View key={`blank-${weekIndex}-${dayIndex}`} style={styles.cell} />
                          );
                        }
                        const key = dayKey(date);
                        const items = byDay.get(key) ?? [];
                        const isToday = key === today;
                        const isSelected = key === selectedDay;
                        return (
                          <DitherPressable
                            radius={shape.full}
                            focusColor={colors.focus}
                            key={key}
                            accessibilityRole="button"
                            accessibilityLabel={`${isToday ? "Today, " : ""}${dateLabel(date)}. ${items.length === 1 ? "1 post" : `${items.length} posts`}`}
                            accessibilityState={{ selected: isSelected }}
                            onPress={() => {
                              if (isSelected) return;
                              void selectionHaptic();
                              setSelectedDate(date);
                            }}
                            style={({ pressed }) => [styles.cell, pressed && { opacity: 0.6 }]}
                          >
                            <View
                              style={[
                                styles.dayCircle,
                                {
                                  width: daySize,
                                  height: daySize,
                                  borderRadius: shape.full,
                                },
                                !isSelected &&
                                  isToday && {
                                    borderWidth: 1.5,
                                    borderColor: colors.primary,
                                  },
                              ]}
                            >
                              {isSelected ? (
                                <Animated.View
                                  pointerEvents="none"
                                  style={[
                                    StyleSheet.absoluteFill,
                                    { borderRadius: shape.full, backgroundColor: colors.primary },
                                    highlightStyle,
                                  ]}
                                />
                              ) : null}
                              <Text
                                style={[
                                  typography.bodyMedium,
                                  { color: colors.onSurface },
                                  isSelected && typography.labelLarge,
                                  isSelected && { color: colors.onPrimary },
                                ]}
                              >
                                {date.getDate()}
                              </Text>
                            </View>
                            <View style={styles.dots}>
                              {items.slice(0, 3).map((item) => (
                                <View
                                  key={item.publication.id}
                                  style={[
                                    styles.dot,
                                    {
                                      backgroundColor: statusColor(
                                        item.publication.status,
                                        colors.status,
                                        colors.onSurfaceVariant,
                                      ),
                                    },
                                  ]}
                                />
                              ))}
                            </View>
                          </DitherPressable>
                        );
                      })}
                    </View>
                  ))}
                </View>
              </View>
            </ScrollView>
          </DitherPanel>
          <ContentSection>
            <ContentTitle>{dateLabel(selectedDate)}</ContentTitle>
            {selectedItems.length === 0 ? (
              <View style={{ gap: spacing.medium, alignItems: "flex-start" }}>
                <Text style={[typography.bodyLarge, { color: colors.onSurfaceVariant }]}>
                  Nothing planned.
                </Text>
                {canEdit ? (
                  <Button
                    title="Write a post"
                    onPress={() => router.setParams({ view: "drafts", compose: "1" })}
                  />
                ) : null}
              </View>
            ) : (
              selectedItems.map((item) => (
                <PublicationRow
                  key={item.publication.id}
                  publication={item.publication}
                  showStatus
                  detail={item.time.toLocaleTimeString("en", {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                  onPress={() =>
                    router.push({
                      pathname: "/publications/[id]",
                      params: { id: item.publication.id },
                    })
                  }
                />
              ))
            )}
          </ContentSection>
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  title: {
    flex: 1,
  },
  nav: {
    flexDirection: "row",
    alignItems: "center",
  },
  content: {
    width: "100%",
    alignSelf: "stretch",
  },
  weekdays: {
    width: "100%",
    flexDirection: "row",
    marginBottom: 4,
  },
  weekday: {
    flex: 1,
    textAlign: "center",
  },
  grid: {
    width: "100%",
  },
  weekRow: {
    flexDirection: "row",
    width: "100%",
  },
  cell: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 3,
    minWidth: 44,
    minHeight: 48,
  },
  dayCircle: {
    alignItems: "center",
    justifyContent: "center",
  },
  dots: {
    flexDirection: "row",
    gap: 2,
    marginTop: 2,
    height: 4,
  },
  dot: {
    width: 4,
    height: 4,
    borderRadius: 2,
  },
});
