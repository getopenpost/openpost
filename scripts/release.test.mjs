import { expect, test } from "bun:test";

import { publishedStableReleaseTagAsync } from "./release.mjs";

test("publishedStableReleaseTagAsync resolves from the first page without paginating", async () => {
  const calls = [];
  const tag = await publishedStableReleaseTagAsync(
    {},
    {
      runGh: async (argv) => {
        calls.push(argv);
        return {
          ok: true,
          stdout: JSON.stringify([
            { tag_name: "v9.50.0", draft: true, prerelease: false, published_at: null },
            {
              tag_name: "v9.49.0",
              draft: false,
              prerelease: false,
              published_at: "2026-12-29T22:45:15Z",
            },
            {
              tag_name: "v9.48.1",
              draft: false,
              prerelease: false,
              published_at: "2026-12-29T13:50:16Z",
            },
          ]),
          stderr: "",
        };
      },
    },
  );
  expect(tag).toBe("v9.49.0");
  expect(calls).toEqual([["gh", "api", "repos/{owner}/{repo}/releases?per_page=30"]]);
});

test("publishedStableReleaseTagAsync falls back to full pagination when page 1 has no eligible release", async () => {
  const calls = [];
  const tag = await publishedStableReleaseTagAsync(
    { excludeTag: "v9.49.0" },
    {
      runGh: async (argv) => {
        calls.push(argv);
        if (calls.length === 1) {
          return {
            ok: true,
            stdout: JSON.stringify([
              {
                tag_name: "v9.49.0",
                draft: false,
                prerelease: false,
                published_at: "2026-12-29T22:45:15Z",
              },
            ]),
            stderr: "",
          };
        }
        return {
          ok: true,
          stdout: JSON.stringify([
            [
              {
                tag_name: "v9.49.0",
                draft: false,
                prerelease: false,
                published_at: "2026-12-29T22:45:15Z",
              },
            ],
            [
              {
                tag_name: "v9.48.1",
                draft: false,
                prerelease: false,
                published_at: "2026-12-29T13:50:16Z",
              },
            ],
          ]),
          stderr: "",
        };
      },
    },
  );
  expect(tag).toBe("v9.48.1");
  expect(calls).toEqual([
    ["gh", "api", "repos/{owner}/{repo}/releases?per_page=30"],
    ["gh", "api", "--paginate", "--slurp", "repos/{owner}/{repo}/releases?per_page=100"],
  ]);
});

test("publishedStableReleaseTagAsync propagates GitHub API errors without hiding them", async () => {
  await expect(
    publishedStableReleaseTagAsync(
      {},
      {
        runGh: async () => ({ ok: false, stdout: "", stderr: "HTTP 502 Bad Gateway" }),
      },
    ),
  ).rejects.toThrow("could not list GitHub releases: HTTP 502 Bad Gateway");
});
