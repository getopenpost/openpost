import { expect, test } from "bun:test";

import { gridLayout, mediaTypeLabel, playLength } from "./media-words";

test("lengths read as a clock and stay away until they are known", () => {
  expect(playLength(7400)).toBe("0:07");
  expect(playLength(750_000)).toBe("12:30");
  expect(playLength(3_723_000)).toBe("1:02:03");
  expect(playLength(200)).toBe("0:01");
  expect(playLength(0)).toBe("");
  expect(playLength(undefined)).toBe("");
});

test("file types read as people say them", () => {
  expect(mediaTypeLabel("image/png")).toBe("PNG image");
  expect(mediaTypeLabel("video/quicktime")).toBe("MOV video");
  expect(mediaTypeLabel("application/vnd.ms-fontobject")).toBe("File");
});

test("tiles fill the whole width with equal squares", () => {
  expect(gridLayout(402, 2)).toEqual({ columns: 3, tile: 398 / 3 });
  expect(gridLayout(320, 2).columns).toBe(3);
  expect(gridLayout(1024, 2).columns).toBe(6);
});
