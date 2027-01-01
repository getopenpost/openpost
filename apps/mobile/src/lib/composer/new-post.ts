import { dayFromKey, dayKey } from "@/lib/format";
import type { Publication } from "@/lib/query-cache";
import { nextHour } from "./next-hour";

const MORNING = 9;

/** The time a new post opens with. A day means its morning, or the next hour once that is over. */
export function plannedTime(
  { at, day }: { at?: string; day?: string },
  now = new Date(),
): Date | null {
  const exact = at ? new Date(at) : null;
  if (exact && !Number.isNaN(exact.getTime())) return exact;
  if (!day) return null;
  const date = dayFromKey(day);
  if (Number.isNaN(date.getTime())) return null;
  if (day === dayKey(now) && now.getHours() >= MORNING) return nextHour(now);
  date.setHours(MORNING, 0, 0, 0);
  return date;
}

/** A post that exists only on this phone. The server gives it an id once there is something in it. */
export function blankPost(workspaceId: string, scheduledAt: Date | null): Publication {
  return {
    id: "",
    workspace_id: workspaceId,
    status: "draft",
    revision: 0,
    title: "",
    source_text: "",
    scheduled_at: scheduledAt?.toISOString(),
    segments: null,
    renditions: null,
    media: null,
  } as Publication;
}

/** Where the edits of a post are kept on this phone. One unfinished new post per workspace. */
export function keptEditsKey(post: Pick<Publication, "id" | "workspace_id">): string {
  return post.id || `new:${post.workspace_id}`;
}
