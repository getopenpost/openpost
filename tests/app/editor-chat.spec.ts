import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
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
  await createWorkspace(request, auth.token, "Editor chat");
  await authenticatePage(page, auth.token);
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
