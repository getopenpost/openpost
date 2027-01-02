import { expect, type APIRequestContext, type Page, type Route } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { authenticatePage } from "./helpers";

export const fixtureDirectory = fileURLToPath(
  new URL("./fixtures/product-screenshots/", import.meta.url),
);
export const captureViewport = { width: 1440, height: 960 };
export async function assertCaptureViewport(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => ({
        horizontalOverflow:
          document.documentElement.scrollWidth > document.documentElement.clientWidth,
        viewportWidth: window.innerWidth,
      })),
    )
    .toEqual({
      horizontalOverflow: false,
      viewportWidth: captureViewport.width,
    });
}
export const fixedNow = "2026-08-20T14:30:00.000Z";
export const rasterFixtureFiles = {
  "rodrigo-avatar": "rodrigo-avatar.png",
  "command-review": "command-review.png",
  "lisbon-tram": "lisbon-tram.png",
  "openpost-logo": "openpost-logo.png",
} as const;
const rodrigoAvatarURL = `/marketing-fixtures/${rasterFixtureFiles["rodrigo-avatar"]}`;

const connectedAccounts = [
  {
    id: "account-linkedin",
    slug: "linkedin-rodrigo",
    platform: "linkedin",
    account_id: "linkedin-rodrigo",
    account_username: "Rodrigo",
    account_avatar_url: rodrigoAvatarURL,
    instance_url: "",
    is_active: true,
    thread_replies_supported: true,
  },
  {
    id: "account-threads",
    slug: "threads-rodrgds",
    platform: "threads",
    account_id: "threads-rodrgds",
    account_username: "rodrgds",
    account_avatar_url: rodrigoAvatarURL,
    instance_url: "",
    is_active: true,
    thread_replies_supported: true,
  },
  {
    id: "account-x",
    slug: "x-rodrgds",
    platform: "x",
    account_id: "x-rodrgds",
    account_username: "rodrgds",
    account_avatar_url: rodrigoAvatarURL,
    instance_url: "",
    is_active: true,
    thread_replies_supported: true,
  },
  {
    id: "account-youtube",
    slug: "youtube-rodrgds",
    platform: "youtube",
    account_id: "youtube-rodrgds",
    account_username: "rodrgds",
    account_avatar_url: rodrigoAvatarURL,
    instance_url: "",
    is_active: true,
    thread_replies_supported: false,
  },
  {
    id: "account-mastodon",
    slug: "mastodon-rgo",
    platform: "mastodon",
    account_id: "mastodon-rgo",
    account_username: "rgo",
    account_avatar_url: rodrigoAvatarURL,
    instance_url: "https://masto.pt",
    is_active: true,
    thread_replies_supported: true,
  },
  {
    id: "account-bluesky",
    slug: "bluesky-rgo-pt",
    platform: "bluesky",
    account_id: "bluesky-rgo-pt",
    account_username: "rgo.pt",
    account_avatar_url: rodrigoAvatarURL,
    instance_url: "",
    is_active: true,
    thread_replies_supported: true,
  },
];

export function connectionReadiness(state: string, connectable: boolean, blocker?: string) {
  return {
    state,
    executable: connectable,
    connectable,
    publishable: false,
    advertisable: false,
    facts: {
      configuration: state === "needs_configuration" ? "missing" : "configured",
      local_test: "unknown",
      live_certification: "unknown",
      approval: "unknown",
      authorization: "unknown",
      control: "enabled",
      policy: "allowed",
    },
    blockers: blocker ? [{ code: blocker }] : [],
  };
}

export const providerFixtures = [
  {
    platform: "x",
    display_name: "X",
    auth_mode: "oauth",
    configured: true,
    status: "available",
    readiness: connectionReadiness("healthy", true),
    description: "Connect an X account.",
  },
  {
    platform: "mastodon",
    display_name: "Mastodon",
    auth_mode: "oauth_oob",
    configured: true,
    status: "available",
    readiness: connectionReadiness("healthy", true),
    description: "Connect any public Mastodon instance.",
  },
  {
    platform: "pixelfed",
    display_name: "Pixelfed",
    auth_mode: "oauth_oob",
    configured: true,
    status: "available",
    readiness: connectionReadiness("healthy", true),
    description: "Connect any public Pixelfed instance.",
  },
  {
    platform: "peertube",
    display_name: "PeerTube",
    auth_mode: "app_password",
    configured: true,
    status: "available",
    readiness: connectionReadiness("healthy", true),
    description: "Connect with instance credentials.",
  },
  {
    platform: "lemmy",
    display_name: "Lemmy",
    auth_mode: "app_password",
    configured: true,
    status: "available",
    readiness: connectionReadiness("healthy", true),
    description: "Connect with instance credentials.",
  },
  {
    platform: "piefed",
    display_name: "PieFed",
    auth_mode: "app_password",
    configured: true,
    status: "available",
    readiness: connectionReadiness("healthy", true),
    description: "Connect with instance credentials.",
  },
  {
    platform: "bluesky",
    display_name: "Bluesky",
    auth_mode: "app_password",
    configured: true,
    status: "available",
    readiness: connectionReadiness("healthy", true),
    description: "Connect with an app password.",
  },
  {
    platform: "linkedin",
    display_name: "LinkedIn",
    auth_mode: "oauth",
    configured: true,
    status: "available",
    readiness: connectionReadiness("healthy", true),
    description: "Connect a LinkedIn profile.",
  },
  {
    platform: "threads",
    display_name: "Threads",
    auth_mode: "oauth",
    configured: true,
    status: "available",
    readiness: connectionReadiness("healthy", true),
    description: "Connect a Threads profile.",
  },
  {
    platform: "facebook",
    display_name: "Facebook Pages",
    auth_mode: "oauth",
    configured: false,
    status: "needs_configuration",
    readiness: connectionReadiness("needs_configuration", false, "missing_configuration"),
    description: "Requires a Meta provider app.",
  },
  {
    platform: "instagram",
    display_name: "Instagram Business",
    auth_mode: "oauth",
    configured: false,
    status: "needs_configuration",
    readiness: connectionReadiness("needs_configuration", false, "missing_configuration"),
    description: "Requires a Meta provider app.",
  },
  {
    platform: "tiktok",
    display_name: "TikTok",
    auth_mode: "oauth",
    configured: false,
    status: "needs_configuration",
    readiness: connectionReadiness("needs_configuration", false, "missing_configuration"),
    description: "Requires a reviewed TikTok provider app.",
  },
  {
    platform: "youtube",
    display_name: "YouTube",
    auth_mode: "oauth",
    configured: true,
    status: "available",
    readiness: connectionReadiness("healthy", true),
    description: "Connect a YouTube channel.",
  },
];

const mediaFixtures = [
  {
    id: "media-launch",
    filename: "command-review.png",
    artwork: "command-review",
    width: 765,
    height: 600,
    size: 306_269,
    favorite: true,
    usage: 3,
    canDelete: false,
  },
  {
    id: "media-workflow",
    filename: "openpost-workflow.png",
    artwork: "workflow",
    width: 1200,
    height: 1200,
    size: 189_440,
    favorite: false,
    usage: 1,
    canDelete: false,
  },
  {
    id: "media-release",
    filename: "release-notes.png",
    artwork: "release",
    width: 1080,
    height: 1350,
    size: 312_080,
    favorite: true,
    usage: 0,
    canDelete: true,
  },
  {
    id: "media-calendar",
    filename: "content-calendar.png",
    artwork: "calendar",
    width: 1600,
    height: 1000,
    size: 276_900,
    favorite: false,
    usage: 2,
    canDelete: false,
  },
  {
    id: "media-library",
    filename: "media-library.png",
    artwork: "library",
    width: 1400,
    height: 1050,
    size: 221_640,
    favorite: false,
    usage: 0,
    canDelete: true,
  },
  {
    id: "media-mark",
    filename: "openpost-mark.png",
    artwork: "mark",
    width: 1200,
    height: 1200,
    size: 142_260,
    favorite: true,
    usage: 4,
    canDelete: false,
  },
  {
    id: "media-rgo",
    filename: "rgo-dot-pt.png",
    artwork: "rgo",
    width: 1600,
    height: 1000,
    size: 198_120,
    favorite: false,
    usage: 1,
    canDelete: false,
  },
];

const imageEditorBackgroundFixture = {
  id: "media-editor-background",
  filename: "lisbon-tram.png",
  artwork: "lisbon-tram",
  width: 1923,
  height: 818,
  size: 1_996_336,
  favorite: true,
  usage: 1,
  canDelete: false,
};
const imageEditorLogoFixture = {
  id: "media-editor-logo",
  filename: "logo.png",
  artwork: "openpost-logo",
  width: 512,
  height: 512,
  size: 10_994,
  favorite: true,
  usage: 1,
  canDelete: false,
};
const editorMediaFixtures = [imageEditorBackgroundFixture, imageEditorLogoFixture];

const allMediaFixtures = [...mediaFixtures, ...editorMediaFixtures];

const artwork = {
  workflow: `
    <svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200" viewBox="0 0 1200 1200">
      <rect width="1200" height="1200" fill="#f3efe8"/><g fill="none" stroke="#292524" stroke-width="18"><path d="M215 330h770M215 600h770M215 870h770"/></g>
      <g fill="#ea580c"><circle cx="300" cy="330" r="68"/><circle cx="600" cy="600" r="68"/><circle cx="900" cy="870" r="68"/></g>
      <text x="160" y="1080" fill="#292524" font-family="system-ui,sans-serif" font-size="64" font-weight="700">Draft · Adapt · Schedule</text>
    </svg>`,
  release: `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1350">
      <rect width="1080" height="1350" fill="#1c1917"/><rect x="120" y="145" width="840" height="1060" rx="60" fill="#292524" stroke="#57534e" stroke-width="8"/>
      <rect x="210" y="345" width="480" height="28" rx="14" fill="#fb923c"/><rect x="210" y="470" width="660" height="24" rx="12" fill="#78716c"/><rect x="210" y="550" width="570" height="24" rx="12" fill="#78716c"/>
      <rect x="210" y="810" width="260" height="110" rx="55" fill="#f97316"/><text x="210" y="275" fill="#fafaf9" font-family="system-ui,sans-serif" font-size="54" font-weight="700">Release notes</text>
    </svg>`,
  calendar: `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000">
      <rect width="1600" height="1000" fill="#172554"/><g fill="#dbeafe" opacity=".96"><rect x="170" y="120" width="1260" height="760" rx="48"/></g>
      <g fill="#bfdbfe"><rect x="260" y="280" width="250" height="150" rx="24"/><rect x="550" y="280" width="250" height="150" rx="24"/><rect x="840" y="280" width="500" height="150" rx="24"/><rect x="260" y="475" width="450" height="245" rx="24"/><rect x="750" y="475" width="590" height="245" rx="24"/></g>
      <circle cx="1250" cy="790" r="62" fill="#f97316"/><path d="m1221 790 21 21 39-46" fill="none" stroke="white" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`,
  library: `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1400 1050">
      <defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#134e4a"/><stop offset="1" stop-color="#5eead4"/></linearGradient></defs><rect width="1400" height="1050" fill="url(#g)"/>
      <g fill="#f0fdfa" opacity=".92"><rect x="165" y="110" width="485" height="365" rx="42"/><rect x="750" y="110" width="485" height="365" rx="42"/><rect x="165" y="570" width="485" height="365" rx="42"/><rect x="750" y="570" width="485" height="365" rx="42"/></g>
      <g fill="#0f766e"><circle cx="408" cy="293" r="86"/><path d="m820 405 105-115 80 75 78-100 90 140Z"/><rect x="270" y="680" width="275" height="34" rx="17"/><rect x="855" y="680" width="275" height="34" rx="17"/></g>
    </svg>`,
  mark: `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1200">
      <rect width="1200" height="1200" fill="#171412"/><g fill="#b74c05"><path d="M170 170h365v365H170zM665 170h365v365H665zM170 665h365v365H170z"/><path d="m665 665 365 365V665z"/></g><path d="m535 535 130 130-130 130-130-130z" fill="#fffaf4"/>
    </svg>`,
  rgo: `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000">
      <rect width="1600" height="1000" fill="#eee8e2"/><rect x="90" y="90" width="1420" height="820" rx="52" fill="#fffaf4" stroke="#302b28" stroke-width="5"/>
      <text x="170" y="410" fill="#302b28" font-family="system-ui,sans-serif" font-size="180" font-weight="760">rgo.pt</text><rect x="175" y="515" width="780" height="28" rx="14" fill="#b74c05"/>
      <text x="175" y="650" fill="#6f655f" font-family="system-ui,sans-serif" font-size="46">Notes on software, design, and the work.</text>
    </svg>`,
} as const;

function mediaFixtureURL(artworkKey: string): string {
  const rasterFilename = rasterFixtureFiles[artworkKey as RasterFixtureKey];
  if (rasterFilename) return `/marketing-fixtures/${rasterFilename}`;
  return `/marketing-fixtures/${artworkKey}.svg`;
}

export async function uploadImageFixture(
  request: APIRequestContext,
  token: string,
  workspaceID: string,
  filename: string,
  image: Buffer,
): Promise<string> {
  const response = await request.post("/api/v1/media/upload", {
    headers: { Authorization: `Bearer ${token}` },
    multipart: {
      workspace_id: workspaceID,
      source: "upload",
      asset_kind: "library",
      retention_class: "library",
      file: {
        name: filename,
        mimeType: "image/png",
        buffer: image,
      },
    },
  });
  if (!response.ok()) {
    throw new Error(`Could not upload ${filename}: ${await response.text()}`);
  }
  const body = (await response.json()) as { id?: string };
  if (!body.id) throw new Error(`Upload for ${filename} returned no media ID`);
  return body.id;
}

function publicationFixture(
  workspaceID: string,
  id: string,
  status: "draft" | "scheduled" | "published",
  title: string,
  occursAt: string,
  accountIDs: string[],
) {
  const accounts = accountIDs
    .map((accountID) => connectedAccounts.find((account) => account.id === accountID))
    .filter((account): account is (typeof connectedAccounts)[number] => Boolean(account));
  return {
    id,
    workspace_id: workspaceID,
    created_by: "readme-demo-user",
    title,
    intent: "post",
    content_profile: "short_text",
    source_text: title,
    source_url: "",
    goal: "",
    audience: "",
    status,
    revision: 1,
    scheduled_at: status === "scheduled" ? occursAt : "",
    actual_run_at: status === "published" ? occursAt : "",
    created_at: occursAt,
    updated_at: occursAt,
    metadata: {},
    renditions: accounts.map((account, index) => ({
      id: `${id}-rendition-${index}`,
      publication_id: id,
      social_account_id: account.id,
      platform: account.platform,
      status,
      position: index,
      settings: {},
      media: [],
    })),
    segments: [
      {
        id: `${id}-segment`,
        position: 0,
        body: title,
        title: "",
        description: "",
        url: "",
        settings: {},
        media: [],
      },
    ],
    media: [],
  };
}

function analyticsFixture() {
  const rangeDates = Array.from({ length: 30 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 6, 22 + index));
    return date.toISOString().slice(0, 10);
  });
  const followerSeries = [
    6744, 6747, 6747, 6746, 6749, 6752, 6755, 6754, 6758, 6762, 6765, 6771, 6770, 6777, 6781, 6790,
    6794, 6801, 6806, 6812, 6820, 6831, 6837, 6845, 6852, 6860, 6870, 6882, 6890, 6901,
  ].map((value, index) => ({ date: rangeDates[index], value }));
  const posts = [
    {
      key: "analytics-rendition-publishing",
      label: "The boring part of publishing should stay boring",
      platform: "threads",
      publication_id: "analytics-publication",
    },
    {
      key: "analytics-rendition-launch-week",
      label: "A calmer way to run launch week",
      platform: "linkedin",
      publication_id: "analytics-publication-launch-week",
    },
    {
      key: "analytics-rendition-daily-shipping",
      label: "What we learned from shipping every day",
      platform: "youtube",
      publication_id: "analytics-publication-daily-shipping",
    },
    {
      key: "analytics-rendition-wayland",
      label: "Finally moved over to Wayland",
      platform: "x",
      publication_id: "analytics-publication-wayland",
    },
    {
      key: "analytics-rendition-image-tools",
      label: "Image tools should make the result easier to share",
      platform: "bluesky",
      publication_id: "analytics-publication-image-tools",
    },
    {
      key: "analytics-rendition-release-notes",
      label: "The release notes people actually read",
      platform: "mastodon",
      publication_id: "analytics-publication-release-notes",
    },
    {
      key: "analytics-rendition-small-fixes",
      label: "Small fixes compound",
      platform: "threads",
      publication_id: "analytics-publication-small-fixes",
    },
    {
      key: "analytics-rendition-queue",
      label: "Why the queue lives in the database",
      platform: "linkedin",
      publication_id: "analytics-publication-queue",
    },
    {
      key: "analytics-rendition-studio",
      label: "A first look at OpenPost Studio",
      platform: "youtube",
      publication_id: "analytics-publication-studio",
    },
    {
      key: "analytics-rendition-provider-rules",
      label: "Every social app has different rules",
      platform: "x",
      publication_id: "analytics-publication-provider-rules",
    },
    {
      key: "analytics-rendition-content-calendar",
      label: "Planning a month without filling every day",
      platform: "bluesky",
      publication_id: "analytics-publication-content-calendar",
    },
    {
      key: "analytics-rendition-founder-workflow",
      label: "The content workflow I use as a solo founder",
      platform: "mastodon",
      publication_id: "analytics-publication-founder-workflow",
    },
  ] as const;
  type TrendSegment = readonly [postIndex: number, value: number];
  const viewSegments: TrendSegment[][] = [
    [],
    [[6, 86]],
    [[7, 3]],
    [],
    [[8, 14]],
    [],
    [[9, 136]],
    [[10, 101]],
    [[11, 2]],
    [],
    [[3, 14]],
    [[8, 211]],
    [[2, 18]],
    [
      [5, 47],
      [1, 5],
    ],
    [[5, 308]],
    [[9, 31]],
    [[2, 432]],
    [[2, 6]],
    [[10, 29]],
    [[2, 4]],
    [[0, 928]],
    [
      [0, 320],
      [1, 258],
    ],
    [
      [3, 15],
      [2, 7],
    ],
    [
      [3, 194],
      [1, 80],
    ],
    [[3, 94]],
    [
      [11, 82],
      [0, 6],
    ],
    [[0, 8]],
    [[8, 46]],
    [[11, 202]],
    [[5, 143]],
  ];
  const engagementSegments: TrendSegment[][] = [
    [],
    [[6, 3]],
    [[7, 1]],
    [],
    [[8, 1]],
    [],
    [[9, 5]],
    [[10, 4]],
    [],
    [],
    [[3, 2]],
    [[8, 8]],
    [[2, 1]],
    [
      [5, 2],
      [1, 1],
    ],
    [[5, 11]],
    [[9, 2]],
    [[2, 18]],
    [],
    [[10, 2]],
    [],
    [[0, 36]],
    [
      [0, 13],
      [1, 10],
    ],
    [
      [3, 1],
      [2, 1],
    ],
    [
      [3, 8],
      [1, 3],
    ],
    [[3, 5]],
    [
      [11, 4],
      [0, 1],
    ],
    [[0, 1]],
    [[8, 3]],
    [[11, 8]],
    [[5, 7]],
  ];
  const buildContentTrend = (segmentsByDay: TrendSegment[][]) =>
    segmentsByDay.map((segments, index) => {
      const items = connectedAccounts.flatMap(({ id, platform, account_username }) => {
        const values = segments.filter(([post]) => posts[post].platform === platform);
        const value = values.reduce((total, [, gained]) => total + gained, 0);
        return values.length
          ? [{ key: id, account_id: id, label: `@${account_username}`, platform, value }]
          : [];
      });
      return {
        date: rangeDates[index],
        value: items.reduce((total, item) => total + item.value, 0),
        items,
      };
    });
  const viewTrend = buildContentTrend(viewSegments);
  const engagementTrend = buildContentTrend(engagementSegments);
  const topOf = (segments: TrendSegment[], from: string, to: string) => {
    const gained = Map.groupBy(segments, ([post]) => post);
    const ranked = [...gained]
      .map(([post, values]) => ({
        publication_id: posts[post].publication_id,
        platforms: [posts[post].platform],
        value: values.reduce((total, [, value]) => total + value, 0),
      }))
      .toSorted((left, right) => right.value - left.value);
    const total = ranked.reduce((sum, { value }) => sum + value, 0);
    return { from, to, gained: total, posts: ranked.slice(0, 2) };
  };
  const topPosts = (measure: string | null, step: number) => {
    const segments = measure === "engagement" ? engagementSegments : viewSegments;
    const days = segments.map((day, index) => topOf(day, rangeDates[index], rangeDates[index]));
    const spans = [];
    for (let start = 0; start < segments.length; start += step) {
      const end = Math.min(segments.length, start + step);
      spans.push(topOf(segments.slice(start, end).flat(), rangeDates[start], rangeDates[end - 1]));
    }
    return {
      best_day: days.reduce((best, day) => (day.gained > best.gained ? day : best)),
      spans,
      posts: posts.map(({ publication_id, label, platform }) => ({
        publication_id,
        title: label,
        published_at: "2026-07-20T09:00:00Z",
        platforms: [platform],
      })),
    };
  };
  const overview = {
    generated_at: "2026-08-20T14:20:00Z",
    last_synced_at: "2026-08-20T14:18:00Z",
    range_days: 30,
    source: "all",
    account_growth_scope: "account_wide",
    content_total: 49,
    summary: {
      followers: { value: 6901, delta: 157, measured: 5 },
      follower_scope: "account_wide",
      engagement: { value: 33, measured: 1 },
      visibility: { value: 12480, measured: 8 },
      views: {
        value: viewTrend.reduce((total, point) => total + point.value, 0),
        measured: 12,
      },
      impressions: { value: 8437, measured: 12 },
      reach: { value: 0, measured: 0 },
      published: 15,
    },
    follower_series: followerSeries,
    trends: {
      followers: followerSeries.slice(1).map((point, index) => ({
        date: point.date,
        value: point.value - followerSeries[index].value,
        items: [
          {
            key: connectedAccounts[index % connectedAccounts.length].id,
            label: `@${connectedAccounts[index % connectedAccounts.length].account_username}`,
            platform: connectedAccounts[index % connectedAccounts.length].platform,
            value: point.value - followerSeries[index].value,
          },
        ],
      })),
      engagement: engagementTrend,
      views: viewTrend,
      visibility: viewTrend,
    },
    accounts: connectedAccounts.map((account, index) => ({
      id: account.id,
      platform: account.platform,
      username: `@${account.account_username}`,
      status: "ok",
      account_supported: true,
      content_supported: true,
      missing_account_scopes: [],
      missing_content_scopes: [],
      metrics: {
        followers: [4120, 1140, 426, 318, 777, 220][index],
        posts: 15,
      },
      follower_delta: [91, 31, 12, 8, 13, 2][index],
      follower_series: index === 0 ? followerSeries : [],
      last_synced_at: "2026-08-20T14:18:00Z",
    })),
    // Sample hours: weekday, hour, posts, typical views, and the ratio to the account's usual.
    posting_times: {
      posts: 24,
      required: 10,
      times: [
        [1, 9, 3, 410, 1.4],
        [2, 9, 2, 520, 1.7],
        [2, 17, 2, 260, 0.9],
        [3, 8, 2, 300, 1],
        [3, 12, 3, 190, 0.7],
        [4, 9, 4, 690, 2.1],
        [4, 17, 2, 430, 1.4],
        [5, 11, 3, 240, 0.8],
        [6, 10, 2, 330, 1.1],
        [0, 18, 1, 210, 0.7],
      ].map(([weekday, hour, posts, typical, of_usual]) => ({
        weekday,
        hour,
        posts,
        typical,
        of_usual,
      })),
      days: [
        { weekday: 4, posts: 6, of_usual: 1.8 },
        { weekday: 2, posts: 4, of_usual: 1.2 },
        { weekday: 1, posts: 3, of_usual: 1.4 },
        { weekday: 3, posts: 5, of_usual: 0.8 },
        { weekday: 5, posts: 3, of_usual: 0.8 },
      ].toSorted((left, right) => right.of_usual - left.of_usual),
    },
    // Sample per-account results, so the network profile and account rows have data to compare.
    performance: connectedAccounts.map((account, index) => ({
      account_id: account.id,
      platform: account.platform,
      username: `@${account.account_username}`,
      status: "ok",
      visibility: { value: [3820, 4910, 1260, 690, 1480, 340][index] ?? 0, measured: 3 },
      engagement: { value: [214, 168, 51, 22, 97, 9][index] ?? 0, measured: 3 },
      followers: [4120, 1140, 426, 318, 777, 220][index],
      follower_delta: [91, 31, 12, 8, 13, 2][index],
      publication_count: [6, 5, 3, 2, 4, 1][index] ?? 0,
      published: [6, 5, 3, 2, 4, 1][index] ?? 0,
    })),
    content: [
      {
        reference: {
          type: "openpost",
          publication_id: "analytics-publication",
          rendition_id: "analytics-rendition",
        },
        source: "openpost",
        publication_id: "analytics-publication",
        rendition_id: "analytics-rendition",
        title: "The boring part of publishing should stay boring",
        excerpt: "Draft once, adapt the details, and keep the result visible.",
        content_profile: "short_text",
        platform: "threads",
        account_id: "account-threads",
        username: "@rodrgds",
        external_url: "https://www.threads.net/@rodrgds/post/demo",
        published_at: "2026-08-19T12:05:00Z",
        status: "ok",
        metric_availability: "available",
        collected_at: "2026-08-20T14:18:00Z",
        metrics: { likes: 22, comments: 6, reposts: 5, impressions: 980 },
        metric_metadata: {
          likes: {
            unit: "count",
            aggregation: "lifetime_total",
            source: "threads",
          },
          comments: {
            unit: "count",
            aggregation: "lifetime_total",
            source: "threads",
          },
          reposts: {
            unit: "count",
            aggregation: "lifetime_total",
            source: "threads",
          },
          impressions: {
            unit: "count",
            aggregation: "lifetime_total",
            source: "threads",
          },
        },
        measurements: {},
        engagement: 33,
        last_synced_at: "2026-08-20T14:18:00Z",
        stale: false,
      },
    ],
    insights: [
      {
        kind: "most_engagement_actions",
        status: "insufficient_data",
        reason: "low_sample",
        period: {
          filter_start: "2026-07-21T14:20:00Z",
          filter_end: "2026-08-20T14:20:00Z",
          aggregation: "lifetime_total",
        },
        metric: "engagement_actions",
        measured_count: 1,
        comparison_sample: 49,
      },
      {
        kind: "strongest_measured_destination",
        status: "insufficient_data",
        reason: "low_sample",
        period: {
          filter_start: "2026-07-21T14:20:00Z",
          filter_end: "2026-08-20T14:20:00Z",
          aggregation: "lifetime_total",
        },
        metric: "engagement_actions",
        measured_count: 1,
        comparison_sample: 49,
        destination_count: 1,
      },
      {
        kind: "follower_decline",
        status: "insufficient_data",
        reason: "no_decline",
        period: {
          filter_start: "2026-07-21T14:20:00Z",
          filter_end: "2026-08-20T14:20:00Z",
          aggregation: "current_snapshot",
        },
        metric: "followers",
        measured_count: 1,
        comparison_sample: 6,
        caveat: "account_wide",
      },
    ],
    publications: [
      {
        publication_id: "analytics-publication",
        title: "The boring part of publishing should stay boring",
        excerpt: "Draft once, adapt the details, and keep the result visible.",
        published_at: "2026-08-19T12:05:00Z",
        metrics: { likes: 22, comments: 6, reposts: 5, impressions: 980 },
        measured: { likes: 1, comments: 1, reposts: 1, impressions: 1 },
        engagement: 33,
        engagement_measured: 1,
        renditions: [
          {
            publication_id: "analytics-publication",
            rendition_id: "analytics-rendition",
            title: "The boring part of publishing should stay boring",
            excerpt: "Draft once, adapt the details, and keep the result visible.",
            platform: "threads",
            account_id: "account-threads",
            username: "@rodrgds",
            external_url: "https://www.threads.net/@rodrgds/post/demo",
            published_at: "2026-08-19T12:05:00Z",
            status: "ok",
            metrics: { likes: 22, comments: 6, reposts: 5, impressions: 980 },
            engagement: 33,
            last_synced_at: "2026-08-20T14:18:00Z",
          },
        ],
      },
    ],
  };
  return { overview, topPosts };
}

export async function installLocalVideoWorkspace(page: Page, sourceBase64: string): Promise<void> {
  await page.addInitScript(
    ({ source }) => {
      Object.defineProperty(window, "showDirectoryPicker", {
        configurable: true,
        value: async () => {
          const handle = await navigator.storage.getDirectory();
          const prototype = Object.getPrototypeOf(handle);
          if (!("queryPermission" in prototype)) {
            Object.defineProperty(prototype, "queryPermission", {
              configurable: true,
              value: async () => "granted",
            });
          }
          if (!("requestPermission" in prototype)) {
            Object.defineProperty(prototype, "requestPermission", {
              configurable: true,
              value: async () => "granted",
            });
          }
          return handle;
        },
      });
      Object.defineProperty(window, "showOpenFilePicker", {
        configurable: true,
        value: async () => {
          const bytes = Uint8Array.from(atob(source), (character) => character.charCodeAt(0));
          const file = new File([bytes], "study-sos-demo.mp4", {
            type: "video/mp4",
            lastModified: Date.parse("2026-03-04T20:29:34.000Z"),
          });
          return [
            {
              kind: "file",
              name: file.name,
              getFile: async () => file,
            },
          ];
        },
      });
    },
    { source: sourceBase64 },
  );
}

export async function createVideoEditorProject(page: Page, name: string): Promise<void> {
  await page.goto("/video-editor");
  await page.getByRole("button", { name: "New video", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New video" });
  await dialog.getByRole("textbox", { name: "Project name" }).fill(name);
  await dialog.getByRole("radio", { name: "This device" }).check();
  await dialog.getByRole("button", { name: "Choose folder" }).click();
  await dialog.getByRole("button", { name: /^YouTube/u }).click();
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page).toHaveURL(/\/video-editor\/[0-9a-f-]+$/u);
  await expect(page.locator("[data-document-menu]")).toBeVisible();
}

// Workspace accounts and the default Social Set that product captures show as destinations.
export async function installCaptureDestinations(
  page: Page,
  workspaceID: string,
  composerAccountIDs?: string[],
): Promise<void> {
  await page.route("**/api/v1/accounts?**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: connectedAccounts,
    });
  });
  await page.route("**/api/v1/social-sets?**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: [
        {
          id: "social-set-shortform",
          workspace_id: workspaceID,
          name: "Shortform writing",
          is_default: true,
          created_at: fixedNow,
          updated_at: fixedNow,
          accounts: connectedAccounts
            .filter((account) => !composerAccountIDs || composerAccountIDs.includes(account.id))
            .map((account, displayOrder) => ({
              social_account_id: account.id,
              platform: account.platform,
              account_username: account.account_username,
              account_avatar_url: account.account_avatar_url,
              display_order: displayOrder,
            })),
        },
      ],
    });
  });
}

export async function prepareProductPage({
  page,
  request,
  auth,
  workspace,
  backgroundMediaID,
  logoMediaID,
  scheme,
  composerAccountIDs,
}: {
  page: Page;
  request: APIRequestContext;
  auth: { token: string };
  workspace: { id: string };
  backgroundMediaID: string;
  logoMediaID: string;
  scheme: "dark" | "light";
  composerAccountIDs?: string[];
}) {
  const rasterFixtureBodies = new Map(
    await Promise.all(
      Object.entries(rasterFixtureFiles).map(
        async ([key, filename]) => [key, await readFile(join(fixtureDirectory, filename))] as const,
      ),
    ),
  );
  imageEditorBackgroundFixture.id = backgroundMediaID;
  imageEditorLogoFixture.id = logoMediaID;
  const profile = await request.patch("/api/v1/auth/profile", {
    headers: { Authorization: `Bearer ${auth.token}` },
    data: {
      display_name: "Rodrigo Dias",
      avatar_url: rodrigoAvatarURL,
    },
  });
  expect(profile.ok()).toBeTruthy();
  const workspaceSettings = await request.patch(`/api/v1/workspaces/${workspace.id}/settings`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    data: {
      timezone: "Europe/Lisbon",
      avatar_url: rodrigoAvatarURL,
    },
  });
  expect(workspaceSettings.ok()).toBeTruthy();

  const draftPublications = [
    publicationFixture(
      workspace.id,
      "draft-wayland",
      "draft",
      "Finally moved over to Wayland. This is what changed.",
      "2026-08-13T18:20:00Z",
      ["account-threads", "account-x"],
    ),
    publicationFixture(
      workspace.id,
      "draft-smart",
      "draft",
      "I hate it when I think I am so smart that I skip the simple fix.",
      "2026-08-06T10:15:00Z",
      ["account-mastodon"],
    ),
    publicationFixture(
      workspace.id,
      "draft-images",
      "draft",
      "Google finally built an image tool I want to keep using.",
      "2026-08-02T08:40:00Z",
      ["account-linkedin"],
    ),
  ];
  const calendarPublications = [
    publicationFixture(
      workspace.id,
      "published-aug-02",
      "published",
      "What I learned rebuilding my publishing workflow",
      "2026-08-02T09:09:00Z",
      ["account-threads", "account-linkedin", "account-bluesky"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-05",
      "published",
      "A small release with a much clearer result",
      "2026-08-05T08:57:00Z",
      ["account-x", "account-bluesky", "account-linkedin"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-07",
      "published",
      "The product work I want to repeat",
      "2026-08-07T13:04:00Z",
      ["account-threads", "account-mastodon", "account-linkedin"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-10",
      "published",
      "One source post, six useful versions",
      "2026-08-10T13:14:00Z",
      ["account-mastodon", "account-x", "account-linkedin", "account-threads"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-12-morning",
      "published",
      "Why I keep the provider limits visible",
      "2026-08-12T10:20:00Z",
      ["account-linkedin"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-12-evening",
      "published",
      "The calendar should tell the truth at a glance",
      "2026-08-12T17:02:00Z",
      ["account-linkedin", "account-threads"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-13",
      "published",
      "Moving the daily setup to Wayland",
      "2026-08-13T17:38:00Z",
      ["account-bluesky", "account-linkedin", "account-x"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-14",
      "published",
      "A cleaner way to ship release notes",
      "2026-08-14T16:09:00Z",
      ["account-linkedin", "account-bluesky", "account-mastodon"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-16",
      "published",
      "What a companies-of-one workflow needs",
      "2026-08-16T12:46:00Z",
      ["account-bluesky"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-17-morning",
      "published",
      "The boring part of publishing should stay boring",
      "2026-08-17T13:05:00Z",
      ["account-threads", "account-linkedin", "account-bluesky"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-17-evening",
      "published",
      "Good automation still leaves the result visible",
      "2026-08-17T14:58:00Z",
      ["account-bluesky", "account-mastodon", "account-linkedin"],
    ),
    publicationFixture(
      workspace.id,
      "published-aug-19",
      "published",
      "One workspace is enough when every state is clear",
      "2026-08-19T08:52:00Z",
      ["account-mastodon", "account-threads", "account-x"],
    ),
    publicationFixture(
      workspace.id,
      "scheduled-aug-21",
      "scheduled",
      "Launch notes for the next OpenPost release",
      "2026-08-21T16:00:00Z",
      ["account-mastodon", "account-x", "account-linkedin"],
    ),
    publicationFixture(
      workspace.id,
      "scheduled-aug-23",
      "scheduled",
      "Three details that made the editor calmer",
      "2026-08-23T10:00:00Z",
      ["account-bluesky", "account-mastodon", "account-x"],
    ),
    publicationFixture(
      workspace.id,
      "scheduled-aug-24",
      "scheduled",
      "A short note on product defaults",
      "2026-08-24T13:00:00Z",
      ["account-mastodon", "account-linkedin", "account-x"],
    ),
  ];

  await authenticatePage(page, auth.token);
  await page.route(
    /\/api\/v1\/(?:app\/bootstrap|auth\/(?:me|session-state))(?:\?.*)?$/u,
    async (route) => {
      const response = await route.fetch();
      const profile = await response.json();
      const user = profile.user ?? profile;
      user.email = "me@rgo.pt";
      await route.fulfill({ response, json: profile });
    },
  );
  await page.addInitScript((scheme) => {
    localStorage.setItem("mode-watcher-mode", scheme);
  }, scheme);
  await page.emulateMedia({
    colorScheme: scheme,
    reducedMotion: "reduce",
  });
  await page.clock.setFixedTime(new Date(fixedNow));
  let editorMediaFixturesEnabled = false;
  const visibleMediaFixtures = () =>
    editorMediaFixturesEnabled ? allMediaFixtures : mediaFixtures;

  const fulfillArtworkFixture = async (route: Route, key?: string) => {
    const rasterBody = key ? rasterFixtureBodies.get(key) : undefined;
    const svgBody = key ? artwork[key as keyof typeof artwork] : undefined;
    if (!rasterBody && !svgBody) {
      await route.abort();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: rasterBody ? "image/png" : "image/svg+xml",
      headers: { "cache-control": "public, max-age=31536000, immutable" },
      body: rasterBody ?? svgBody,
    });
  };
  await page.route("**/marketing-fixtures/**", async (route) => {
    const filename = new URL(route.request().url()).pathname.split("/").at(-1);
    await fulfillArtworkFixture(route, filename?.replace(/\.(?:png|svg)$/u, ""));
  });
  // Media files and their thumbnails: /media/<id> and /media/<id>/thumb/<size>.
  await page.route(/\/media\/(media-[\w-]+)(?:\/thumb\/\w+)?(?:\?.*)?$/u, async (route) => {
    const mediaID = /\/media\/(media-[\w-]+)/u.exec(new URL(route.request().url()).pathname)?.[1];
    const item = allMediaFixtures.find((candidate) => candidate.id === mediaID);
    // The dev server also serves route modules such as /src/routes/media/media-library.svelte.ts.
    if (!item) return route.fallback();
    await fulfillArtworkFixture(route, item.artwork);
  });

  await installCaptureDestinations(page, workspace.id, composerAccountIDs);
  await page.route("**/api/v1/accounts/providers*", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: providerFixtures,
    });
  });
  await page.route("**/api/v1/provider-readiness**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: {
        providers: connectedAccounts.map((account) => ({
          provider: account.platform,
          configured_app_state: "ready",
          connected_accounts: 1,
          blocking_issues: [],
          next_actions: [],
        })),
      },
    });
  });
  await page.route("**/api/v1/capabilities/resolve", async (route) => {
    const body = route.request().postDataJSON() as {
      account_ids?: string[];
      intent?: string;
    };
    const accounts = (body.account_ids ?? [])
      .map((accountID) => connectedAccounts.find((account) => account.id === accountID))
      .filter((account): account is (typeof connectedAccounts)[number] => Boolean(account))
      .map((account) => ({
        account_id: account.id,
        active_constraints: {},
        capability_revision: "product-screenshot-v1",
        compatible: true,
        intents: ["post", "thread"],
        issues: [],
        label:
          providerFixtures.find((provider) => provider.platform === account.platform)
            ?.display_name ?? account.platform,
        media: {
          allowed_mimes: ["image/jpeg", "image/png", "video/mp4"],
          max_count: 4,
          min_count: 0,
          requires_https_fetchable: false,
          requires_public_url: false,
        },
        media_shapes: ["landscape", "portrait", "square"],
        native_scheduling: false,
        openpost_queued: true,
        output_profile: account.platform,
        profile: account.platform,
        provider: account.platform,
        requires_app_review: false,
        requires_public_media: false,
        immediate_readiness: { state: "healthy", publishable: true },
        scheduled_readiness: { state: "healthy", publishable: true },
        setting_groups: [],
        text_limit: account.platform === "x" ? 280 : 3_000,
      }));
    await route.fulfill({
      contentType: "application/json",
      json: { accounts },
    });
  });
  await page.route("**/api/v1/media?**", async (route) => {
    const fixtures = visibleMediaFixtures();
    await route.fulfill({
      contentType: "application/json",
      json: {
        total: fixtures.length,
        limit: 40,
        offset: 0,
        media: fixtures.map((item, index) => ({
          id: item.id,
          workspace_id: workspace.id,
          mime_type: "image/png",
          size: item.size,
          original_filename: item.filename,
          width: item.width,
          height: item.height,
          alt_text: `${item.filename.replace(/\.png$/, "")} marketing artwork`,
          is_favorite: item.favorite,
          created_at: new Date(Date.parse(fixedNow) - index * 86_400_000).toISOString(),
          url: mediaFixtureURL(item.artwork),
          thumbnail_url: mediaFixtureURL(item.artwork),
          usage_count: item.usage,
          can_delete: item.canDelete,
          processing_status: "ready",
          processing_progress: 100,
          analysis_status: "complete",
          duration_ms: 0,
          frame_rate: 0,
          source: "upload",
          asset_kind: "image",
          tags: [],
        })),
      },
    });
  });
  // A server without AI writes no alt text, so nothing in a capture waits for one.
  await page.route("**/api/v1/media/*/alt-text/generate", (route) =>
    route.fulfill({ status: 501, contentType: "application/problem+json", json: { status: 501 } }),
  );
  await page.route("**/api/v1/media/storage?**", async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: {
        used_bytes: 31_247_565,
        asset_count: visibleMediaFixtures().length,
        internal_bytes: 0,
        limit_bytes: 0,
      },
    });
  });
  await page.route("**/api/v1/publications?**", async (route) => {
    const requestURL = new URL(route.request().url());
    const status = requestURL.searchParams.get("status");
    const publications =
      status === "draft" || requestURL.searchParams.get("activity_bucket") === "draft"
        ? draftPublications
        : calendarPublications.filter(
            (publication) => status !== "scheduled" || publication.status === "scheduled",
          );
    const limit = Number(requestURL.searchParams.get("limit")) || publications.length;
    await route.fulfill({
      contentType: "application/json",
      headers: {
        "X-Has-More": String(publications.length > limit),
        "X-Total-Count": String(publications.length),
      },
      json: publications.slice(0, limit),
    });
  });
  await page.route("**/api/v1/posts/schedule-overview?**", async (route) => {
    const month = new URL(route.request().url()).searchParams.get("month") ?? "";
    const dayCounts = new Map<string, number>();
    if (month === "2026-08") {
      for (const publication of calendarPublications) {
        const date = (publication.actual_run_at || publication.scheduled_at).slice(0, 10);
        dayCounts.set(date, (dayCounts.get(date) ?? 0) + 1);
      }
    }
    await route.fulfill({
      contentType: "application/json",
      json: {
        month,
        selected_workspace_id: workspace.id,
        days: [...dayCounts].map(([date, count]) => ({ date, count })),
        platforms: [],
        workspaces: [],
      },
    });
  });
  await page.route("**/api/v1/account-features?**", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/v1/analytics**", async (route) => {
    const { overview, topPosts } = analyticsFixture();
    const { pathname, searchParams } = new URL(route.request().url());
    await route.fulfill({
      contentType: "application/json",
      json: pathname.endsWith("/top-posts")
        ? topPosts(searchParams.get("measure"), Number(searchParams.get("step") ?? 1))
        : overview,
    });
  });
  await page.route(`**/api/v1/workspaces/${workspace.id}/setup`, async (route) => {
    await route.fulfill({
      contentType: "application/json",
      json: {
        activated: true,
        visible: false,
        completed_steps: 4,
        total_steps: 4,
        steps: [
          { id: "workspace", completed: true },
          { id: "destination", completed: true },
          { id: "composition", completed: true },
          { id: "publication", completed: true },
        ],
      },
    });
  });
  let publicationRevision = 0;
  let publicationState: Record<string, unknown> = {};
  await page.route("**/api/v1/publications", async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    publicationRevision += 1;
    publicationState = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      contentType: "application/json",
      json: {
        ...publicationState,
        id: "screenshot-publication",
        workspace_id: workspace.id,
        revision: publicationRevision,
        status: "draft",
        renditions: publicationState.renditions ?? [],
      },
    });
  });
  await page.route("**/api/v1/publications/screenshot-publication", async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }
    publicationRevision += 1;
    publicationState = {
      ...publicationState,
      ...(route.request().postDataJSON() as Record<string, unknown>),
    };
    await route.fulfill({
      contentType: "application/json",
      json: {
        ...publicationState,
        id: "screenshot-publication",
        workspace_id: workspace.id,
        revision: publicationRevision,
        status: "draft",
        renditions: publicationState.renditions ?? [],
      },
    });
  });
  return {
    calendarPublications,
    enableEditorMedia() {
      editorMediaFixturesEnabled = true;
    },
  };
}
