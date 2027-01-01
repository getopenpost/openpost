import { expect, test } from "bun:test";
import { blankPost, keptEditsKey, plannedTime } from "./new-post";

const afternoon = new Date(2026, 4, 12, 15, 20);

test("a day opens with its morning, or the next hour once today's morning is over", () => {
  expect(plannedTime({ day: "2026-05-14" }, afternoon)).toEqual(new Date(2026, 4, 14, 9));
  expect(plannedTime({ day: "2026-05-12" }, afternoon)).toEqual(new Date(2026, 4, 12, 16));
  expect(plannedTime({ day: "2026-05-12" }, new Date(2026, 4, 12, 7))).toEqual(
    new Date(2026, 4, 12, 9),
  );
});

test("an exact time wins over the day, and nonsense means no time", () => {
  const at = new Date(2026, 4, 20, 18, 45);
  expect(plannedTime({ at: at.toISOString(), day: "2026-05-14" }, afternoon)).toEqual(at);
  expect(plannedTime({}, afternoon)).toBeNull();
  expect(plannedTime({ at: "soon", day: "someday" }, afternoon)).toBeNull();
});

test("an unfinished new post is kept per workspace until it has an id", () => {
  const post = blankPost("workspace-1", null);
  expect(keptEditsKey(post)).toBe("new:workspace-1");
  expect(keptEditsKey({ ...post, id: "post-1" })).toBe("post-1");
});
