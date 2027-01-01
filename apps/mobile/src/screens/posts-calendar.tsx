import { useCallback, useMemo, useState } from "react";
import { RefreshControl, SectionList, View } from "react-native";

import { MonthSheet } from "@/components/posts/month-sheet";
import { OpenTimeRow } from "@/components/posts/open-time-row";
import { POST_CARD_GAP, PostCard } from "@/components/posts/post-card";
import { WeekStrip, type DayStatuses } from "@/components/posts/week-strip";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { useTabBarSpace } from "@/components/tabs/tab-shell";
import { BodyText, SectionHeader } from "@/components/ui";
import { addDays, agenda, postsByDay, weekOf, type CalendarEntry } from "@/lib/calendar";
import { dayFromKey, dayKey, dayTitle } from "@/lib/format";
import { useFreeTimes, useWeekStart } from "@/lib/post-reads";
import { useCalendarPublications, type PublicationListItem } from "@/lib/queries";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

export default function CalendarScreen({
  canEdit,
  monthOpen,
  onMonthDismiss,
  onOpen,
}: {
  canEdit: boolean;
  monthOpen: boolean;
  onMonthDismiss: () => void;
  onOpen: (post: PublicationListItem) => void;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const barSpace = useTabBarSpace();
  const weekStart = useWeekStart();
  const today = dayKey(new Date());
  const [selected, setSelected] = useState(today);

  // The week before and after are read too, so a swipe lands on days that are already there.
  const firstDay = weekOf(selected, weekStart)[0];
  const from = addDays(firstDay, -7);
  const before = addDays(firstDay, 14);
  const publications = useCalendarPublications(
    dayFromKey(from).toISOString(),
    dayFromKey(before).toISOString(),
  );
  // Free times come by workspace day, which can differ from this phone's by one.
  const freeTimes = useFreeTimes(
    addDays(selected, -1),
    addDays(selected, 1),
    canEdit && selected >= today,
  );
  const pullRefresh = usePullRefresh(publications, freeTimes);

  const hasData = publications.data !== undefined;
  const settled = !publications.isPlaceholderData;
  const posts = useMemo(() => postsByDay(publications.data ?? []), [publications.data]);
  const statuses: DayStatuses = useMemo(
    () => new Map([...posts].map(([day, items]) => [day, items.map(({ post }) => post.status)])),
    [posts],
  );
  const waitingForTimes = canEdit && selected >= today && freeTimes.isPending && !freeTimes.isError;
  const sections = useMemo(
    () =>
      agenda({
        canPlan: canEdit,
        day: selected,
        free: freeTimes.data ?? [],
        loaded: (day) => settled && !(day === selected && waitingForTimes),
        posts,
        today,
      }),
    [canEdit, freeTimes.data, posts, selected, settled, today, waitingForTimes],
  );

  const renderItem = useCallback(
    ({ item }: { item: CalendarEntry<PublicationListItem> }) =>
      item.kind === "post" ? (
        <PostCard at={item.at} post={item.post} onPress={onOpen} />
      ) : item.kind === "free" ? (
        <OpenTimeRow at={item.at} />
      ) : item.kind === "plan" ? (
        <OpenTimeRow day={item.day} />
      ) : (
        <BodyText style={{ marginHorizontal: 6 }}>No posts on this day.</BodyText>
      ),
    [onOpen],
  );

  return (
    <>
      <SectionList
        sections={hasData ? sections : []}
        keyExtractor={(item) => item.key}
        stickySectionHeadersEnabled={false}
        initialNumToRender={6}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingBottom: spacing.large + barSpace,
          paddingHorizontal: spacing.large,
        }}
        ItemSeparatorComponent={Gap}
        ListHeaderComponent={
          <View style={{ gap: spacing.small }}>
            <WeekStrip
              onSelect={setSelected}
              selected={selected}
              statuses={statuses}
              today={today}
              weekStart={weekStart}
            />
            <DelayedQueryPlaceholder
              pending={!hasData && publications.isPending}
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
              <QueryNotice
                message="You are offline. Calendar entries may be out of date."
                offline
              />
            ) : null}
            {freeTimes.isError && hasData && !publications.isError ? (
              <QueryNotice
                message="Could not load free times."
                retry={() => void freeTimes.refetch()}
              />
            ) : null}
          </View>
        }
        refreshControl={<RefreshControl {...pullRefresh} tintColor={colors.onSurfaceVariant} />}
        renderItem={renderItem}
        renderSectionHeader={({ section }) => (
          <View style={{ paddingTop: 24 }}>
            <SectionHeader label={dayTitle(dayFromKey(section.key))} />
          </View>
        )}
      />
      {monthOpen ? (
        <MonthSheet
          onDismiss={onMonthDismiss}
          onSelect={setSelected}
          selected={selected}
          weekStart={weekStart}
        />
      ) : null}
    </>
  );
}

function Gap() {
  return <View style={{ height: POST_CARD_GAP }} />;
}
