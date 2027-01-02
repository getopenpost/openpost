import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { authenticatePage, createWorkspace, password, registerUser } from "./helpers";

interface McpResult {
  sessions?: Array<{ id: string; project_id: string }>;
  request?: {
    status?: string;
    error?: { message?: string };
    result?: Record<string, unknown>;
  };
}

async function mcpTool(
  request: APIRequestContext,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<McpResult> {
  const response = await request.post("/mcp", {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      jsonrpc: "2.0",
      id: randomUUID(),
      method: "tools/call",
      params: { name, arguments: args },
    },
  });
  expect(response.ok()).toBeTruthy();
  const payload = (await response.json()) as {
    error?: { message?: string };
    result?: { structuredContent?: McpResult };
  };
  expect(payload.error, payload.error?.message).toBeUndefined();
  expect(payload.result?.structuredContent).toBeDefined();
  return payload.result!.structuredContent!;
}

test("Video Editor prepares pieces while idle and reuses untouched pieces after a caption edit", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  // Small CI runners may report <= 4 vCPUs, where idle render-ahead skips by design.
  await page.addInitScript(() => {
    if ((navigator.hardwareConcurrency ?? 0) < 8) {
      Object.defineProperty(navigator, "hardwareConcurrency", {
        configurable: true,
        value: 8,
      });
    }
  });

  const auth = await registerUser(request, `video-render-ahead-${randomUUID()}@example.com`);
  const workspace = (await createWorkspace(request, auth.token, "Render ahead")) as { id: string };
  const tokenResponse = await request.post("/api/v1/api-tokens", {
    headers: { Authorization: `Bearer ${auth.token}` },
    data: {
      name: "Render ahead agent",
      current_password: password,
      scope: "mcp:full",
      workspace_id: workspace.id,
    },
  });
  expect(tokenResponse.ok()).toBeTruthy();
  const token = ((await tokenResponse.json()) as { token: string }).token;

  await authenticatePage(page, auth.token);
  await page.goto("/video-editor");
  await page.getByRole("button", { name: "New video", exact: true }).click();
  const newVideo = page.getByRole("dialog", { name: "New video" });
  await newVideo.getByRole("radio", { name: "OpenPost cloud" }).check();
  await newVideo.getByRole("button", { name: "Custom", exact: true }).click();
  await newVideo.getByRole("spinbutton", { name: "Width", exact: true }).fill("640");
  const height = newVideo.getByRole("spinbutton", {
    name: "Height",
    exact: true,
  });
  await height.fill("360");
  await height.press("Tab");
  await newVideo.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator("[data-document-menu]")).toBeVisible({
    timeout: 30_000,
  });
  const projectId = new URL(page.url()).pathname.split("/").at(-1)!;

  let session: { id: string; project_id: string } | undefined;
  await expect
    .poll(async () => {
      const sessions = await mcpTool(request, token, "editor_sessions", {
        workspace_id: workspace.id,
      });
      session = sessions.sessions?.find((entry) => entry.project_id === projectId);
      return session?.id;
    })
    .toBeTruthy();
  if (!session) throw new Error("The editor session is missing");
  const scope = { workspace_id: workspace.id, session_id: session.id };

  const initial = await mcpTool(request, token, "editor_context", scope);
  const setup = await mcpTool(request, token, "video_edit", {
    ...scope,
    project_id: projectId,
    expected_revision: initial.request?.result?.revision,
    request_id: randomUUID(),
    actions: [
      { kind: "shape.add", value: { kind: "rectangle", frame: 0 } },
      // Still pictures are prepared in pieces of up to 30 s, so the second scene starts after that.
      { kind: "shape.add", value: { kind: "ellipse", frame: 1050 } },
      {
        kind: "captions.import_srt",
        value: {
          srt: [
            "1",
            "00:00:00,000 --> 00:00:04,000",
            "Opening section caption",
            "",
            "2",
            "00:00:35,000 --> 00:00:39,000",
            "Second section caption",
            "",
          ].join("\n"),
        },
      },
    ],
  });
  expect(setup.request?.status, JSON.stringify(setup.request?.error)).toBe("completed");
  expect(setup.request?.result?.status).toBe("committed");

  const inspected = await mcpTool(request, token, "timeline_inspect", scope);
  const inspectedItems = (inspected.request?.result?.items ?? []) as Array<{
    id: string;
    type: string;
  }>;
  const subtitle = inspectedItems.find((entry) => entry.type === "subtitle");
  expect(subtitle?.id).toBeTruthy();
  const subtitleDetail = await mcpTool(request, token, "timeline_inspect", {
    ...scope,
    item_id: subtitle!.id,
  });
  const detailItems = (subtitleDetail.request?.result?.items ?? []) as Array<{
    cues?: Array<{ id: string }>;
  }>;
  const secondCueId = detailItems[0]?.cues?.[1]?.id ?? "";
  expect(secondCueId).toBeTruthy();

  // Leave the editor quiet so background render-ahead prepares the pieces after 2 s idle.
  // Poll at intervals longer than the 2 s quiet window so preflight checks do not reset idle.
  let idlePrepared: { ready_pieces?: number; total_pieces?: number } | undefined;
  await expect
    .poll(
      async () => {
        const preflight = await mcpTool(request, token, "export_preflight", {
          ...scope,
          project_id: projectId,
          format: "mp4",
          quality: "standard",
          captions: "burn",
        });
        idlePrepared = preflight.request?.result?.prepared as
          | { ready_pieces?: number; total_pieces?: number }
          | undefined;
        return idlePrepared?.ready_pieces ?? 0;
      },
      { intervals: [5_000, 5_000, 5_000, 5_000], timeout: 60_000 },
    )
    .toBeGreaterThan(0);
  expect(idlePrepared?.total_pieces).toBeGreaterThanOrEqual(2);

  // First export uses the pieces prepared during idle.
  const firstExport = await mcpTool(request, token, "export_start", {
    ...scope,
    project_id: projectId,
    expected_revision: setup.request?.result?.after_revision,
    request_id: randomUUID(),
    format: "mp4",
    quality: "standard",
    captions: "burn",
    destination: "project",
  });
  expect(firstExport.request?.status, JSON.stringify(firstExport.request?.error)).toBe("completed");
  const firstExportId = String(firstExport.request?.result?.export_id ?? "");
  let firstJob: {
    status?: string;
    error?: string;
    result?: { file_size?: number; cached_seconds?: number };
  } = {};
  await expect
    .poll(
      async () => {
        const status = await mcpTool(request, token, "export_status", {
          ...scope,
          project_id: projectId,
          export_id: firstExportId,
        });
        firstJob = (status.request?.result ?? {}) as typeof firstJob;
        return firstJob.error ?? firstJob.status;
      },
      { timeout: 90_000 },
    )
    .toBe("completed");
  expect(firstJob.result?.file_size).toBeGreaterThan(0);
  expect(firstJob.result?.cached_seconds).toBeGreaterThan(0);

  // Edit only the second caption so the opening piece stays valid in browser storage.
  const captionEdit = await mcpTool(request, token, "video_edit", {
    ...scope,
    project_id: projectId,
    expected_revision: setup.request?.result?.after_revision,
    request_id: randomUUID(),
    actions: [
      {
        kind: "caption.set",
        target_id: subtitle!.id,
        value: { cue_id: secondCueId, text: "Updated second section caption" },
      },
    ],
  });
  expect(captionEdit.request?.result?.status, JSON.stringify(captionEdit.request?.error)).toBe(
    "committed",
  );

  const afterCaptionPreflight = await mcpTool(request, token, "export_preflight", {
    ...scope,
    project_id: projectId,
    format: "mp4",
    quality: "standard",
    captions: "burn",
  });
  const afterPrepared = afterCaptionPreflight.request?.result?.prepared as {
    ready_pieces: number;
    total_pieces: number;
  };
  expect(afterPrepared.ready_pieces).toBeGreaterThan(0);
  expect(afterPrepared.ready_pieces).toBeLessThan(afterPrepared.total_pieces);

  // Export immediately after the caption edit: report must confirm cached seconds reused.
  const secondExport = await mcpTool(request, token, "export_start", {
    ...scope,
    project_id: projectId,
    expected_revision: captionEdit.request?.result?.after_revision,
    request_id: randomUUID(),
    format: "mp4",
    quality: "standard",
    captions: "burn",
    destination: "project",
  });
  expect(secondExport.request?.status, JSON.stringify(secondExport.request?.error)).toBe(
    "completed",
  );
  const secondExportId = String(secondExport.request?.result?.export_id ?? "");
  let secondJob: {
    status?: string;
    error?: string;
    result?: { file_size?: number; cached_seconds?: number };
  } = {};
  await expect
    .poll(
      async () => {
        const status = await mcpTool(request, token, "export_status", {
          ...scope,
          project_id: projectId,
          export_id: secondExportId,
        });
        secondJob = (status.request?.result ?? {}) as typeof secondJob;
        return secondJob.error ?? secondJob.status;
      },
      { timeout: 90_000 },
    )
    .toBe("completed");
  expect(secondJob.result?.file_size).toBeGreaterThan(0);
  expect(secondJob.result?.cached_seconds).toBeGreaterThan(0);
});
