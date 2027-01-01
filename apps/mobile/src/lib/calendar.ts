import { calendarOccurrence, dayFromKey, dayKey } from "./format";

/** `weekStart` is the first day of a week as in the workspace's `week_start`: Sunday is 0. */
export function calendarWeeks(month: Date, weekStart = 0): (Date | null)[][] {
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const cells: (Date | null)[] = Array.from(
    { length: (new Date(year, monthIndex, 1).getDay() - weekStart + 7) % 7 },
    () => null,
  );

  for (let day = 1; day <= daysInMonth; day += 1) {
    cells.push(new Date(year, monthIndex, day));
  }
  while (cells.length % 7 !== 0) cells.push(null);

  const weeks: (Date | null)[][] = [];
  for (let index = 0; index < cells.length; index += 7) {
    weeks.push(cells.slice(index, index + 7));
  }
  return weeks;
}

export function shiftCalendarMonth(date: Date, delta: number): Date {
  const finalDay = new Date(date.getFullYear(), date.getMonth() + delta + 1, 0).getDate();
  return new Date(date.getFullYear(), date.getMonth() + delta, Math.min(date.getDate(), finalDay));
}

/** Steps whole days on this phone's calendar, so a clock change never skips or repeats one. */
export function addDays(key: string, days: number): string {
  const date = dayFromKey(key);
  return dayKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() + days));
}

/** Counts weeks from a fixed one, so each week has its own number to slide to. */
export function weekNumber(key: string, weekStart: number): number {
  const [year, month, day] = key.split("-").map(Number);
  const days = Date.UTC(year, month - 1, day) / 86_400_000;
  // 1 January 1970 was a Thursday.
  return Math.floor((days + 4 - weekStart) / 7);
}

export function weekOf(key: string, weekStart: number): string[] {
  const first = addDays(key, -((dayFromKey(key).getDay() - weekStart + 7) % 7));
  return Array.from({ length: 7 }, (_, index) => addDays(first, index));
}

type DatedPost = Parameters<typeof calendarOccurrence>[0] & { id: string };
type FreeTime = { at: string };

export type CalendarEntry<Post> =
  | { kind: "post"; key: string; at: string; post: Post }
  | { kind: "free"; key: string; at: string }
  | { kind: "plan"; key: string; day: string }
  | { kind: "nothing"; key: string };

export type CalendarDay<Post> = { key: string; data: CalendarEntry<Post>[] };

export function postsByDay<Post extends DatedPost>(
  posts: readonly Post[],
): Map<string, { at: string; post: Post }[]> {
  const days = new Map<string, { at: string; post: Post }[]>();
  for (const post of posts) {
    const date = calendarOccurrence(post);
    if (!date) continue;
    const key = dayKey(date);
    const day = days.get(key) ?? [];
    day.push({ at: date.toISOString(), post });
    days.set(key, day);
  }
  for (const day of days.values()) day.sort((a, b) => a.at.localeCompare(b.at));
  return days;
}

/**
 * The chosen day with its free times, then the days after it. A day still ahead with nothing on it
 * offers one row to plan a post; `loaded` keeps that offer back until the day has been read.
 */
export function agenda<Post extends DatedPost>({
  canPlan,
  day,
  days = 7,
  free,
  loaded,
  posts,
  today,
}: {
  canPlan: boolean;
  day: string;
  days?: number;
  free: readonly FreeTime[];
  loaded: (day: string) => boolean;
  posts: ReadonlyMap<string, readonly { at: string; post: Post }[]>;
  today: string;
}): CalendarDay<Post>[] {
  const sections: CalendarDay<Post>[] = [];
  for (let index = 0; index < days; index += 1) {
    const key = addDays(day, index);
    const entries: CalendarEntry<Post>[] = (posts.get(key) ?? []).map(({ at, post }) => ({
      kind: "post",
      key: post.id,
      at,
      post,
    }));
    const chosen = index === 0;
    if (chosen && canPlan) {
      for (const { at } of free) {
        const date = new Date(at);
        if (dayKey(date) === key)
          entries.push({ kind: "free", key: `free-${at}`, at: date.toISOString() });
      }
      entries.sort((a, b) => ("at" in a && "at" in b ? a.at.localeCompare(b.at) : 0));
    }
    if (!entries.length && loaded(key)) {
      if (canPlan && key >= today) entries.push({ kind: "plan", key: `plan-${key}`, day: key });
      else if (chosen) entries.push({ kind: "nothing", key: `nothing-${key}` });
    }
    if (entries.length || chosen) sections.push({ key, data: entries });
  }
  return sections;
}
