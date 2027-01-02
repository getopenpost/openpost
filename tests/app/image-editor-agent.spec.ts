import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { authenticatePage, createWorkspace, password, registerUser } from "./helpers";

interface Reply {
  status: string;
  result: Record<string, any>;
  image?: Buffer;
}

/** Calls one MCP tool as an agent would, following slow work until it is done. */
function agent(request: APIRequestContext, token: string) {
  const calls: { name: string; seconds: number }[] = [];
  const send = async (name: string, args: Record<string, unknown>) => {
    const response = await request.post("/mcp", {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        jsonrpc: "2.0",
        id: randomUUID(),
        method: "tools/call",
        params: { name, arguments: args },
      },
    });
    const { error, result } = await response.json();
    expect(error, JSON.stringify(error)).toBeUndefined();
    return result as { structuredContent: Record<string, any>; content: Record<string, any>[] };
  };
  const call = async (name: string, args: Record<string, unknown> = {}): Promise<Reply> => {
    const started = Date.now();
    let reply = await send(name, args);
    const { id } = reply.structuredContent.request;
    while (
      ["pending", "queued", "leased", "running"].includes(reply.structuredContent.request.status)
    ) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      reply = await send("editor_work_status", { request_id: id });
    }
    calls.push({ name, seconds: (Date.now() - started) / 1000 });
    const { status, result, error } = reply.structuredContent.request;
    const image = reply.content.find((entry) => entry.type === "image");
    return {
      status,
      result: status === "completed" ? result : error,
      ...(image && { image: Buffer.from(image.data, "base64") }),
    };
  };
  const edit = async (actions: Record<string, unknown>[]) => {
    const reply = await call("image_edit", { actions });
    expect(reply.status, JSON.stringify(reply.result)).toBe("completed");
    return reply.result;
  };
  return { call, edit, calls };
}

/** Pictures drawn on the spot: two landscapes and a person in front of a wall. */
async function drawPictures(page: Page): Promise<Record<string, Buffer>> {
  const drawn = await page.evaluate(() => {
    const draw = (
      width: number,
      height: number,
      paint: (context: CanvasRenderingContext2D) => void,
    ) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      paint(canvas.getContext("2d")!);
      return canvas.toDataURL("image/png").split(",")[1]!;
    };
    const hills = (sky: string, ground: string) =>
      draw(1600, 1000, (context) => {
        const gradient = context.createLinearGradient(0, 0, 0, 1000);
        gradient.addColorStop(0, sky);
        gradient.addColorStop(1, "#fff7ed");
        context.fillStyle = gradient;
        context.fillRect(0, 0, 1600, 1000);
        context.fillStyle = ground;
        for (const [x, radius] of [
          [200, 500],
          [900, 620],
          [1500, 480],
        ] as const) {
          context.beginPath();
          context.arc(x, 1200, radius, 0, Math.PI * 2);
          context.fill();
        }
      });
    return {
      "dawn.png": hills("#fb923c", "#7c2d12"),
      "coast.png": hills("#38bdf8", "#0f766e"),
      "person.png": draw(1000, 1200, (context) => {
        context.fillStyle = "#dbe4ee";
        context.fillRect(0, 0, 1000, 1200);
        context.fillStyle = "#1d4ed8";
        context.beginPath();
        context.ellipse(500, 1150, 330, 480, 0, 0, Math.PI * 2);
        context.fill();
        context.fillStyle = "#c98f6b";
        context.fillRect(440, 560, 120, 160);
        context.beginPath();
        context.ellipse(500, 440, 150, 190, 0, 0, Math.PI * 2);
        context.fill();
        context.fillStyle = "#3f2a1d";
        context.beginPath();
        context.ellipse(500, 330, 165, 120, 0, Math.PI, Math.PI * 2);
        context.fill();
      }),
    };
  });
  return Object.fromEntries(
    Object.entries(drawn).map(([name, data]) => [name, Buffer.from(data, "base64")]),
  );
}

// One agent makes a carousel, a set of cards and other sizes with a handful of
// calls. If the browser commands, the relay or the tool definitions drift apart,
// one of these steps fails.
test("an agent designs, fills, resizes and exports in the open Image Editor", async ({
  page,
  request,
}, testInfo) => {
  test.setTimeout(420_000);
  const auth = await registerUser(request, `image-agent-${randomUUID()}@example.com`);
  const workspace = (await createWorkspace(request, auth.token, "Image agent")) as { id: string };
  const headers = { Authorization: `Bearer ${auth.token}` };
  const { token } = await (
    await request.post("/api/v1/api-tokens", {
      headers,
      data: {
        name: "Image agent",
        current_password: password,
        scope: "mcp:full",
        workspace_id: workspace.id,
      },
    })
  ).json();
  await authenticatePage(page, auth.token);
  const start = await (
    await request.post("/api/v1/image-editor/designs", {
      headers,
      data: {
        workspace_id: workspace.id,
        title: "Start",
        preset_key: "instagram-square",
        width_px: 1080,
        height_px: 1080,
      },
    })
  ).json();
  await page.goto(`/image-editor/${start.id}`);
  for (const [name, buffer] of Object.entries(await drawPictures(page))) {
    const uploaded = await request.post("/api/v1/media/upload", {
      headers,
      multipart: { workspace_id: workspace.id, file: { name, mimeType: "image/png", buffer } },
    });
    expect(uploaded.ok(), await uploaded.text()).toBeTruthy();
  }
  const { call, edit, calls } = agent(request, token);
  const keep = async (name: string, reply: Reply) => {
    expect(reply.status, JSON.stringify(reply.result)).toBe("completed");
    await writeFile(testInfo.outputPath(name), reply.image!);
  };
  const open = async (id: string) => {
    await expect
      .poll(async () => (await call("editor_context")).result.project_id, { timeout: 60_000 })
      .toBe(id);
  };
  await expect
    .poll(
      async () =>
        (
          await request.post("/mcp", {
            headers: { Authorization: `Bearer ${token}` },
            data: {
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name: "editor_sessions", arguments: { workspace_id: workspace.id } },
            },
          })
        )
          .json()
          .then((body) => body.result.structuredContent.sessions.length),
      { timeout: 60_000 },
    )
    .toBe(1);

  const created = await call("project_create", { name: "Carousel", format: "instagram-portrait" });
  expect(created.status, JSON.stringify(created.result)).toBe("completed");
  await open(created.result.project_id);

  const slides = [
    { title: "Three slow mornings", body: "A small plan for a calm week.", image: "dawn.png" },
    { title: "Wake before the phone", body: "Leave it in the kitchen overnight." },
    { title: "Walk to the water", body: "Ten minutes is enough to change the day." },
    { title: "Write one line", body: "What would make today good? Only one line, on paper." },
    { title: "Coffee without a screen", body: "Sit down. Look out of the window." },
    { title: "Save this for Monday", body: "Tell us which morning you kept.", image: "coast.png" },
  ];
  const composed = await edit([
    {
      kind: "design.compose",
      args: {
        pages: slides.map(({ title, body, image }, index) => ({
          name: `Slide ${index + 1}`,
          stack: image ? "bottom" : "middle",
          background: image
            ? { image, overlay: { color: "#111827", opacity: 0.75, side: "bottom" } }
            : index % 2
              ? "#fff7ed"
              : { gradient: { colors: ["#0f172a", "#1d4ed8"], angle: 60 } },
          layers: [
            { text: title, role: "title", name: "Title" },
            { text: body, role: "body", name: "Body" },
          ],
        })),
      },
    },
  ]);
  expect(composed.results[0].page_ids).toHaveLength(6);
  expect(composed.results[0].does_not_fit).toBeUndefined();
  const inspected = await call("image_inspect", { view: "compact" });
  expect(inspected.result.pages.map((entry: any) => entry.size)).toEqual(
    Array(6).fill("1080x1350"),
  );
  expect(inspected.result.pages[2].layers[0]).toContain("Walk to the water");
  const checked = await edit([{ kind: "design.check", args: {} }]);
  expect(checked.results[0].checks).toEqual([]);
  await keep("carousel.jpg", await call("preview_render", { all_pages: true }));

  const cutout = await edit([
    {
      kind: "page.add",
      args: {
        name: "Person",
        background: "#fde68a",
        layers: [{ media: "person.png", name: "Person", at: "bottom", margin: 0, width: "80%" }],
      },
    },
    { kind: "background.remove", args: { layer_id: "$1.layers[0].id" } },
  ]);
  await keep("cutout.jpg", await call("preview_render", { page_id: cutout.results[0].id }));

  const copies = await edit([
    {
      kind: "design.copies",
      args: { formats: ["instagram-square", "story-reel-slide", "x-landscape"] },
    },
  ]);
  expect(copies.results[0].designs).toHaveLength(3);
  for (const design of copies.results[0].designs) {
    expect((await call("project_open", { project_id: design.project_id })).status).toBe(
      "completed",
    );
    await open(design.project_id);
    await keep(
      `size-${design.width_px}x${design.height_px}.jpg`,
      await call("preview_render", { all_pages: true }),
    );
  }

  const cards = await call("project_create", { name: "Cards", format: "instagram-square" });
  await open(cards.result.project_id);
  await edit([
    {
      kind: "design.compose",
      args: {
        pages: [
          {
            background: "#ecfeff",
            layers: [
              { media: "coast.png", name: "Photo", height: 520 },
              { text: "Title goes here", role: "title", name: "Title" },
              { text: "One line about it", role: "body", name: "Body" },
            ],
          },
        ],
      },
    },
    { kind: "template.save", args: { name: "Card" } },
  ]);
  const filledDesign = await call("project_create", {
    name: "Twenty cards",
    format: "instagram-square",
  });
  await open(filledDesign.result.project_id);
  const rows = Array.from({ length: 20 }, (_, index) => ({
    Title: `Tip ${index + 1}`,
    Body: "A short idea that is easy to try before lunch.",
    Photo: index % 2 ? "dawn.png" : "coast.png",
  }));
  const filled = await edit([{ kind: "design.fill", args: { template: "Card", rows } }]);
  expect(filled.results[0].page_ids).toHaveLength(20);
  await keep("cards.jpg", await call("preview_render", { all_pages: true }));

  const exporting = await call("export_start", { format: "jpeg", all_pages: true });
  let job = exporting.result;
  while (job.status === "running")
    job = (await call("export_status", { export_id: job.export_id, wait_seconds: 20 })).result;
  expect(job.status, JSON.stringify(job)).toBe("completed");
  expect(new Set(job.result.files.map((file: any) => file.media_id)).size).toBe(20);
  await writeFile(testInfo.outputPath("calls.json"), JSON.stringify(calls, null, 1));

  const broken = await call("image_edit", {
    actions: [
      { kind: "layer.set", args: { layer_ids: ["Nope"], opacity: 2 } },
      { kind: "design.warp", args: {} },
    ],
  });
  expect(broken.status).toBe("failed");
  expect(broken.result.message).toContain("actions[0]");
  expect(broken.result.message).toContain("actions[1]");
});
