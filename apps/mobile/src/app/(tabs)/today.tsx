import type { Today } from "@openpost/query-catalog";
import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState, RefreshControl, ScrollView, View } from "react-native";

import { PageHeader } from "@/components/page-header";
import { InitialQueryError, QueryNotice } from "@/components/query-state";
import { useTabBarSpace } from "@/components/tabs/tab-shell";
import { BestPost, FreeTimes, LaterPosts } from "@/components/today/day-rows";
import { MovePost } from "@/components/posts/move-post";
import { NeedsYou } from "@/components/today/needs-you";
import { TodayPlaceholder } from "@/components/today/today-placeholder";
import { NothingPlanned, UpNext } from "@/components/today/up-next";
import { WeekCards } from "@/components/today/week-cards";
import { Screen, SectionHeader } from "@/components/ui";
import { dayKey } from "@/lib/format";
import { useToday, useWorkspaceCapabilities, useWorkspaceId } from "@/lib/queries";
import type { Publication } from "@/lib/query-cache";
import { freeTimes, needsYou, postsAhead } from "@/lib/today-view";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

const MINUTE = 60_000;
const FREE_SHOWN = 3;

export default function TodayScreen() {
  const workspaceId = useWorkspaceId();
  return <TodayPage key={workspaceId} />;
}

/** The time, moving on with each minute while the screen is looked at. */
function useMinute(): number {
  const focused = useIsFocused();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!focused) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      clearTimeout(timer);
      setNow(Date.now());
      timer = setTimeout(tick, MINUTE - (Date.now() % MINUTE) + 50);
    };
    tick();
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") tick();
      else clearTimeout(timer);
    });
    return () => {
      clearTimeout(timer);
      appState.remove();
    };
  }, [focused]);
  return now;
}

function TodayPage() {
  const { colors, spacing } = useNativeTheme().manifest;
  const canEdit = useWorkspaceCapabilities()?.can_edit === true;
  const query = useToday();
  const pullRefresh = usePullRefresh(query);
  const barSpace = useTabBarSpace();
  const now = useMinute();
  const [moving, setMoving] = useState<Publication | null>(null);
  const today = query.data;
  const offline = query.fetchStatus === "paused";

  // The day is over or a post is due, so what is stored has moved on.
  const due = Boolean(
    today &&
    (now >= Date.parse(today.days?.[0]?.ends_at ?? "") ||
      postsAhead(today).some((post) => Date.parse(post.scheduled_at ?? "") <= now)),
  );
  const readAgain = useEffectEvent(() => void query.refetch());
  useEffect(() => {
    if (due) readAgain();
  }, [due, now]);

  // A post may have been written, moved or answered on another screen since.
  const focused = useIsFocused();
  const left = useRef(false);
  useEffect(() => {
    if (!focused) left.current = true;
    else if (left.current) readAgain();
  }, [focused]);

  const timeZone = today?.timezone;
  const date = new Date(now);
  return (
    <Screen>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: spacing.large + barSpace }}
        refreshControl={<RefreshControl {...pullRefresh} tintColor={colors.onSurfaceVariant} />}
      >
        <PageHeader
          title={date.toLocaleDateString(undefined, { timeZone, weekday: "long" })}
          detail={date.toLocaleDateString(undefined, { timeZone, day: "numeric", month: "long" })}
        />
        <View style={{ gap: 24, paddingHorizontal: spacing.large }}>
          {query.isError ? (
            today ? (
              <QueryNotice
                message="Could not refresh. This is your day as it was last read."
                retry={() => void query.refetch()}
              />
            ) : (
              <InitialQueryError
                title="Could not load your day"
                message={query.error instanceof Error ? query.error.message : "Try again."}
                retry={() => void query.refetch()}
              />
            )
          ) : today && offline ? (
            <QueryNotice message="You are offline. This may be out of date." offline />
          ) : null}
          {today ? (
            <Day
              canEdit={canEdit}
              now={now}
              onMove={setMoving}
              onReturn={() => void query.refetch()}
              today={today}
            />
          ) : query.isPending ? (
            <TodayPlaceholder offline={offline} />
          ) : null}
        </View>
      </ScrollView>
      {moving && canEdit ? (
        <MovePost key={moving.id} publication={moving} onClose={() => setMoving(null)} />
      ) : null}
    </Screen>
  );
}

function Day({
  canEdit,
  now,
  onMove,
  onReturn,
  today,
}: {
  canEdit: boolean;
  now: number;
  onMove: (publication: Publication) => void;
  onReturn: () => void;
  today: Today;
}) {
  const [next, ...others] = postsAhead(today);
  const day = dayKey(new Date(now));
  const later = others.filter((post) => dayKey(new Date(post.scheduled_at ?? "")) === day);
  const { more, shown } = needsYou(today, canEdit, now);
  const free = freeTimes(today, now);
  // The empty card already offers the first one.
  const offered = canEdit ? (next ? free : free.slice(1)).slice(0, FREE_SHOWN) : [];
  return (
    <>
      <WeekCards today={today} week={today.week} />
      <View>
        <SectionHeader label="Up next" />
        {next ? (
          <UpNext canEdit={canEdit} now={now} onMove={onMove} publication={next} />
        ) : (
          <NothingPlanned at={free[0]} canEdit={canEdit} now={now} />
        )}
      </View>
      {shown.length || more ? <NeedsYou more={more} needs={shown} onReturn={onReturn} /> : null}
      {later.length ? <LaterPosts title="Later today" posts={later} /> : null}
      {offered.length ? <FreeTimes now={now} times={offered} /> : null}
      {today.week.best ? <BestPost best={today.week.best} /> : null}
    </>
  );
}
