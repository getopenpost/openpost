import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { generationKey } from "../../scripts/e2e-media-generation";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";

interface Call {
  operation: string;
  arguments: Record<string, unknown>;
}
interface Answer {
  text?: string;
  calls?: Call[];
  /** Never answers, so the request can be stopped. */
  hang?: boolean;
}
interface Sent {
  context: string;
  commands: string;
  messages: { role: string; content: string; images?: string[] }[];
}

/** Plays recorded model answers. Everything else is the real app, editor and server. */
async function playAnswers(page: Page) {
  const answers: Answer[] = [];
  const sent: Sent[] = [];
  await page.route("**/api/v1/editor-agent/assistant", async (route) => {
    sent.push(route.request().postDataJSON());
    const answer = answers.shift() ?? { text: "The recording ended." };
    if (answer.hang) return;
    const calls = (answer.calls ?? []).map((call) => ({ id: randomUUID(), ...call }));
    const events = [
      { type: "started" },
      { type: "text", text: answer.text ?? "" },
      {
        type: "message",
        message: {
          role: "assistant",
          content: answer.text ?? "",
          tool_calls: calls.map((call) => ({
            id: call.id,
            name: call.operation,
            arguments: JSON.stringify(call.arguments),
          })),
        },
        calls,
      },
      { type: "done", next: calls.length ? "tools" : "answer" },
    ];
    await route
      .fulfill({
        contentType: "application/x-ndjson",
        body: events.map((event) => JSON.stringify(event)).join("\n"),
      })
      .catch(() => {});
  });
  return { answers, sent };
}

async function signIn(page: Page, request: Parameters<typeof registerUser>[0]) {
  const auth = await registerUser(request, `editor-chat-${randomUUID()}@example.com`);
  const workspace = await createWorkspace(request, auth.token, "Editor chat");
  await authenticatePage(page, auth.token);
  return { workspace, headers: { Authorization: `Bearer ${auth.token}` } };
}

/** What the generation stand-in was asked to make. */
async function made(request: Parameters<typeof registerUser>[0]): Promise<{ prompt?: string }[]> {
  const boundary = Number(process.env.OPENPOST_APP_E2E_PORT ?? 18180) + 12;
  return (await request.get(`http://127.0.0.1:${boundary}/studiorouter/requests`)).json();
}

test("a design starts from words, changes by talking, and can be undone", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await signIn(page, request);
  const { answers, sent } = await playAnswers(page);
  answers.push(
    {
      calls: [
        {
          operation: "image_edit",
          arguments: {
            summary: "Made the first version",
            actions: [
              {
                kind: "design.compose",
                args: {
                  background: "#1d4ed8",
                  pages: [
                    {
                      name: "Cover",
                      layers: [
                        { text: "Summer sale", role: "title", color: "white" },
                        { text: "Everything 30% off", role: "subtitle", color: "white" },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    },
    { text: "Here is a first version of your story." },
  );
  await page.goto("/image-editor");
  const describe = page.getByLabel("Describe what you want to make");
  await describe.fill("A story announcing our summer sale");
  await describe.press("Enter");

  const chat = page.getByTestId("editor-chat");
  await expect(chat.getByText("Here is a first version of your story.")).toBeVisible({
    timeout: 60_000,
  });
  await expect(chat.getByRole("button", { name: "Made the first version" })).toBeVisible();
  await expect(chat.locator("figure img")).toHaveCount(2);
  expect(sent[0]!.context).toContain("1080x1920");
  expect(sent[0]!.commands).toContain("design.compose:");
  // The model sees the result once, with the receipt of the edit.
  expect(sent[1]!.messages.at(-1)!.content).toContain("committed");
  expect(sent[1]!.messages.at(-1)!.images).toHaveLength(1);

  const bigger = (size: number) => ({
    calls: [
      {
        operation: "image_edit",
        arguments: {
          summary: `Set the title to ${size}`,
          actions: [{ kind: "text.style", args: { layer_ids: ["Summer sale"], size } }],
        },
      },
    ],
  });
  const box = chat.getByRole("textbox");
  answers.push(bigger(150), { text: "The title stands out more." });
  await box.fill("The title should stand out");
  await box.press("Enter");
  await expect(chat.getByText("The title stands out more.")).toBeVisible();
  expect(sent[2]!.context).toContain("Nothing is selected");

  // A step shows its layer. "This" is then that layer, and "/" offers requests that fit it.
  await chat.getByRole("button", { name: "Set the title to 150" }).click();
  await expect(chat.getByRole("button", { name: "Remove Summer sale" })).toBeVisible();
  await box.fill("/");
  await expect(chat.getByRole("option", { name: "Make this bigger" })).toBeVisible();
  await box.press("Enter");
  await expect(box).toHaveValue("Make this bigger");
  answers.push(bigger(200), { text: "The title is bigger now." });
  await box.press("Enter");
  await expect(chat.getByText("The title is bigger now.")).toBeVisible();
  expect(sent[4]!.context).toMatch(/Selected: .+"Summer sale"/);
  await chat.getByRole("button", { name: "Undo", exact: true }).last().click();
  await expect(chat.getByText("Undone", { exact: true })).toBeVisible();

  // Up arrow brings the last request back.
  await box.press("ArrowUp");
  await expect(box).toHaveValue("Make this bigger");

  // Deleting a filled page is asked first, with what it takes away.
  answers.push(
    {
      calls: [
        {
          operation: "image_edit",
          arguments: {
            summary: "Added a page",
            actions: [{ kind: "page.duplicate", args: { page_ids: [openPage(sent)] } }],
          },
        },
      ],
    },
    { text: "There are two pages now." },
    {
      calls: [
        {
          operation: "image_edit",
          arguments: {
            summary: "Deleted the first page",
            actions: [{ kind: "page.delete", args: { page_ids: [openPage(sent)] } }],
          },
        },
      ],
    },
    { text: "Both pages are still there." },
  );
  await box.fill("Add a second page");
  await box.press("Enter");
  await expect(chat.getByText("There are two pages now.")).toBeVisible();
  await box.fill("Delete the first page");
  await box.press("Enter");
  await expect(chat.getByText("This deletes 1 of 2 pages. Go ahead?")).toBeVisible();
  await chat.getByRole("button", { name: "Keep everything" }).click();
  await expect(chat.getByText("Both pages are still there.")).toBeVisible();

  // The conversation is still there after a reload.
  await page.reload();
  await page.getByRole("button", { name: "Assistant" }).click();
  await expect(chat.getByText("The title is bigger now.")).toBeVisible({ timeout: 30_000 });

  await page.setViewportSize({ width: 320, height: 640 });
  await expect(box).toBeInViewport();
});

/** The page the last request was about. */
function openPage(sent: Sent[]): string {
  return /On screen: page (\S+)/.exec(sent.at(-1)!.context)![1]!;
}

test("a video is edited by talking, stopped, and undo respects a later edit", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  await signIn(page, request);
  const { answers, sent } = await playAnswers(page);
  answers.push(
    {
      calls: [
        {
          operation: "video_edit",
          arguments: {
            summary: "Added the title",
            actions: [{ kind: "text.add", value: { text: "My new course", frame: 0 } }],
          },
        },
      ],
    },
    { text: "The reel has its title." },
  );
  await page.goto("/video-editor");
  const describe = page.getByLabel("Describe what you want to make");
  await describe.fill("A 30 second reel that introduces my new course");
  await describe.press("Enter");
  const chat = page.getByTestId("editor-chat");
  const box = chat.getByRole("textbox");
  await expect(chat.getByText("The reel has its title.")).toBeVisible({ timeout: 60_000 });
  expect(sent[0]!.context).toContain("1080x1920");
  expect(sent[0]!.commands).toContain("clip.split:");
  expect(sent[1]!.messages.at(-1)!.images).toHaveLength(1);
  await expect(chat.locator("figure img").first()).toBeVisible();
  await chat.getByRole("button", { name: "Added the title" }).click();
  await expect(chat.getByRole("button", { name: "Remove My new course" })).toBeVisible();

  // An attached picture joins the project and the request.
  answers.push({ text: "I can use your picture." });
  const picker = page.waitForEvent("filechooser");
  await chat.getByRole("button", { name: "Attach a file" }).click();
  await (
    await picker
  ).setFiles(
    fileURLToPath(new URL("./fixtures/product-screenshots/lisbon-tram.png", import.meta.url)),
  );
  await box.fill("Use this as the background");
  await expect(chat.getByRole("button", { name: "Remove lisbon-tram.png" })).toBeVisible();
  await expect(chat.getByRole("button", { name: "Send" })).toBeEnabled({ timeout: 30_000 });
  await box.press("Enter");
  await expect(chat.getByText("I can use your picture.")).toBeVisible();
  expect(sent.at(-1)!.context).toMatch(/Attached to this request.+lisbon-tram\.png \(media \S+\)/);
  expect(sent.at(-1)!.messages.at(-1)!.images).toHaveLength(1);

  // A stopped request frees the box at once.
  answers.push({ hang: true });
  await box.fill("Make it longer");
  await box.press("Enter");
  await chat.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(chat.getByText("Stopped. Finished steps are kept.")).toBeVisible();

  // Someone edits after the assistant, so its Undo explains instead of undoing their work.
  await page.getByRole("button", { name: "Undo", exact: true }).first().focus();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Delete");
  await chat.getByRole("button", { name: "Undo", exact: true }).first().click();
  await expect(chat.getByText("Something changed after this. Undo that first.")).toBeVisible();

  await page.setViewportSize({ width: 320, height: 640 });
  await expect(box).toBeInViewport();
});

test("the Assistant says why it cannot answer and what helps", async ({ page, request }) => {
  await signIn(page, request);
  await page.route("**/api/v1/editor-agent/assistant/status*", (route) =>
    route.fulfill({ json: { available: false, reason: "paid_plan_required" } }),
  );
  await page.goto("/image-editor");
  await expect(page.getByRole("button", { name: "New design" })).toBeEnabled();
  await expect(page.getByLabel("Describe what you want to make")).toHaveCount(0);
  await page.getByRole("button", { name: "New design" }).click();
  await page.getByRole("button", { name: "Assistant" }).click({ timeout: 30_000 });
  const chat = page.getByTestId("editor-chat");
  await expect(chat.getByText("The assistant is included with paid plans.")).toBeVisible();
  await expect(chat.getByRole("link", { name: "View plans" })).toBeVisible();
  await expect(chat.getByRole("link", { name: "Use your own AI app" })).toHaveAttribute(
    "href",
    /tab=developer#mcp-connect/,
  );
});

test("the Assistant makes a clip after a yes and places it while editing goes on", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const { workspace, headers } = await signIn(page, request);
  const connected = await request.put("/api/v1/media-generation/connection", {
    headers,
    data: { workspace_id: workspace.id, api_key: generationKey },
  });
  expect(connected.status(), await connected.text()).toBe(204);
  const { answers, sent } = await playAnswers(page);
  answers.push(
    {
      calls: [
        {
          operation: "video_edit",
          arguments: {
            summary: "Added the title",
            actions: [{ kind: "text.add", value: { text: "Harbour", frame: 0 } }],
          },
        },
      ],
    },
    { text: "The title is there." },
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/video-editor");
  const describe = page.getByLabel("Describe what you want to make");
  await describe.fill("A reel about the harbour");
  await describe.press("Enter");
  const chat = page.getByTestId("editor-chat");
  const box = chat.getByRole("textbox");
  await expect(chat.getByText("The title is there.")).toBeVisible({ timeout: 60_000 });
  const clips = page.locator("[data-timeline-item-id]");
  await expect(clips).toHaveCount(1);
  const title = await clips.first().getAttribute("data-timeline-item-id");

  const prompt = `Boats leave the harbour ${randomUUID()}`;
  const generate = (changes: Record<string, unknown> = {}): Answer => ({
    calls: [
      {
        operation: "generate_media",
        arguments: {
          summary: "Boats leaving the harbour",
          model: "sample-motion",
          mode: "animate",
          prompt,
          inputs: { picture: ["frame:10"] },
          options: { duration: 5 },
          place: { after_item: title },
          ...changes,
        },
      },
    ],
  });
  answers.push(generate(), { text: "Then I leave it as it is." });
  await box.fill("Continue from this frame after the title");
  await box.press("Enter");
  await expect(chat.getByText("Generate with Sample Motion for about $0.15?")).toBeVisible({
    timeout: 30_000,
  });
  await expect(chat.getByText("Seconds: 5")).toBeVisible();
  await chat.getByRole("button", { name: "Don't generate" }).click();
  await expect(chat.getByText("Then I leave it as it is.")).toBeVisible();
  expect((await made(request)).filter((entry) => entry.prompt === prompt)).toHaveLength(0);

  answers.push(generate(), { text: "It is being made." });
  await box.fill("Do it after all");
  await box.press("Enter");
  await chat.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(chat.getByText("It is being made.")).toBeVisible();
  await expect(chat.getByText("Generating. You can keep editing.")).toBeVisible();
  expect(sent.at(-1)!.messages.at(-1)!.content).toContain("being_made");
  // A reload in between loses nothing.
  await page.reload();
  await page.getByRole("button", { name: "Assistant" }).click({ timeout: 30_000 });
  await expect(clips).toHaveCount(2, { timeout: 60_000 });
  const added = chat.getByRole("button", { name: "Boats leaving the harbour" });
  await expect(added).toBeEnabled({ timeout: 30_000 });
  await expect(chat.getByText("Generating. You can keep editing.")).toHaveCount(0);
  expect((await made(request)).filter((entry) => entry.prompt === prompt)).toHaveLength(1);
  await chat.getByRole("button", { name: "Undo", exact: true }).last().click();
  await expect(clips).toHaveCount(1);

  answers.push(generate({ prompt: "Something impossible" }), { text: "It is being made." });
  await box.fill("Now something impossible");
  await box.press("Enter");
  await chat.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(chat.getByText("The sample model could not make this.")).toBeVisible({
    timeout: 60_000,
  });
});

test("the Assistant draws from the page and replaces a picture", async ({ page, request }) => {
  test.setTimeout(150_000);
  const { workspace, headers } = await signIn(page, request);
  await request.put("/api/v1/media-generation/connection", {
    headers,
    data: { workspace_id: workspace.id, api_key: generationKey },
  });
  const { answers, sent } = await playAnswers(page);
  const generate = (changes: Record<string, unknown>): Answer => ({
    calls: [
      {
        operation: "generate_media",
        arguments: { summary: "A tiled wall", model: "sample-picture", ...changes },
      },
    ],
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/image-editor/new?workspace=${workspace.id}`);
  await page.getByRole("button", { name: "New design", exact: true }).click();
  await page.getByRole("button", { name: "Assistant" }).click({ timeout: 30_000 });
  const chat = page.getByTestId("editor-chat");
  const box = chat.getByRole("textbox");
  answers.push(generate({ mode: "draw", prompt: "Tiles", place: { background: true } }), {
    text: "The wall goes behind the title.",
  });
  await box.fill("Put a tiled wall in the background");
  await box.press("Enter");
  await chat.getByRole("button", { name: "Generate", exact: true }).click({ timeout: 30_000 });
  await expect(chat.getByRole("button", { name: "A tiled wall" })).toBeEnabled({
    timeout: 60_000,
  });
  const layers = page.getByRole("tree", { name: "Layers", exact: true }).getByRole("treeitem");
  // A background is part of the page, so it can never cover what is on it.
  await expect(layers).toHaveCount(0);

  answers.push(generate({ mode: "change", prompt: "Warmer", inputs: { picture: ["page"] } }), {
    text: "A second one is being made.",
  });
  await box.fill("Make a warmer version of this page");
  await box.press("Enter");
  await chat.getByRole("button", { name: "Generate", exact: true }).click({ timeout: 30_000 });
  await expect(layers).toHaveCount(1, { timeout: 60_000 });
  expect(sent.at(-1)!.context).toContain("background picture");
  await expect(chat.getByRole("button", { name: "A tiled wall" })).toHaveCount(2);

  answers.push({ text: "I see one picture." });
  await box.fill("What is on the page?");
  await box.press("Enter");
  await expect(chat.getByText("I see one picture.")).toBeVisible();
  const picture = /back to front:\n(\S+) /.exec(sent.at(-1)!.context)![1]!;
  answers.push(
    generate({
      mode: "change",
      prompt: "Cooler",
      inputs: { picture: [picture] },
      place: { layer_id: picture },
    }),
    { text: "The new version takes its place." },
  );
  await box.fill("Make this picture cooler");
  await box.press("Enter");
  await chat.getByRole("button", { name: "Generate", exact: true }).click({ timeout: 30_000 });
  await expect(chat.getByRole("button", { name: "Undo", exact: true })).toHaveCount(3, {
    timeout: 60_000,
  });
  await expect(layers).toHaveCount(1);
});
