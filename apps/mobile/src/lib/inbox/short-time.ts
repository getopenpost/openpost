const MINUTE = 60_000;

/** "12 min", "3 h", "Yesterday", "Wed", then a date. Screen readers get `relativeTime` instead. */
export function shortTime(iso: string | null | undefined, now = Date.now()): string {
  const time = Date.parse(iso ?? "");
  if (!Number.isFinite(time)) return "";
  const minutes = Math.floor((now - time) / MINUTE);
  if (minutes < 1) return "Now";
  if (minutes < 60) return `${minutes} min`;
  const date = new Date(time);
  const today = new Date(now);
  const midnight = (day: Date) =>
    new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const days = Math.round((midnight(today) - midnight(date)) / (24 * 60 * MINUTE));
  if (days === 0) return `${Math.floor(minutes / 60)} h`;
  if (days === 1) return "Yesterday";
  if (days < 7) return date.toLocaleDateString("en", { weekday: "short" });
  return date.toLocaleDateString("en", {
    month: "short",
    day: "numeric",
    year: date.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}
