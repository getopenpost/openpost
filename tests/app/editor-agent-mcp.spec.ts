import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { authenticatePage, createWorkspace, password, registerUser } from "./helpers";

async function mcpTool(
  request: APIRequestContext,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, any>> {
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
    result?: { structuredContent?: Record<string, any> };
  };
  expect(payload.error, payload.error?.message).toBeUndefined();
  expect(payload.result?.structuredContent).toBeDefined();
  return payload.result!.structuredContent!;
}

async function mcpPreview(
  request: APIRequestContext,
  token: string,
  args: Record<string, unknown>,
  name = "preview_render",
): Promise<{
  receipt: Record<string, any>;
  image: { type: string; mimeType: string; data: string };
}> {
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
  const payload = await response.json();
  expect(payload.error).toBeUndefined();
  expect(
    payload.result.structuredContent.request.status,
    JSON.stringify(payload.result.structuredContent.request.error),
  ).toBe("completed");
  const image = payload.result.content.find((entry: { type: string }) => entry.type === "image");
  expect(image?.mimeType).toBe("image/jpeg");
  expect(Buffer.from(image.data, "base64").subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
  return { receipt: payload.result.structuredContent.request, image };
}

function testToneWAV(): Buffer {
  const sampleRate = 48_000;
  const sampleCount = sampleRate;
  const wav = Buffer.alloc(44 + sampleCount * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(sampleCount * 2, 40);
  for (let index = 0; index < sampleCount; index += 1) {
    wav.writeInt16LE(
      Math.round(Math.sin((index * Math.PI * 2 * 440) / sampleRate) * 6000),
      44 + index * 2,
    );
  }
  return wav;
}

test("MCP edits the open Video Editor live with retry and stale revision protection", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const auth = await registerUser(request, `editor-agent-video-${randomUUID()}@example.com`);
  const workspace = (await createWorkspace(request, auth.token, "Video agent")) as { id: string };
  const tokenResponse = await request.post("/api/v1/api-tokens", {
    headers: { Authorization: `Bearer ${auth.token}` },
    data: {
      name: "Editor agent",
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
  await newVideo.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator("[data-document-menu]")).toBeVisible({ timeout: 30_000 });
  const projectId = new URL(page.url()).pathname.split("/").at(-1)!;

  // The editor registers its relay session after it loads; no agent shows in the UI until it edits.
  let session: { id: string; project_id: string } | undefined;
  await expect
    .poll(async () => {
      const sessions = await mcpTool(request, token, "editor_sessions", {
        workspace_id: workspace.id,
      });
      session = sessions.sessions.find(
        (entry: { project_id: string }) => entry.project_id === projectId,
      );
      return session?.id;
    })
    .toBeTruthy();
  if (!session) throw new Error("The editor session is missing");
  expect(session).not.toHaveProperty("epoch");
  const scope = { workspace_id: workspace.id, session_id: session.id };
  const library = await mcpTool(request, token, "media_library", scope);
  expect(library.request.result.media_count).toBe(0);
  const before = await mcpTool(request, token, "editor_context", scope);
  expect(before.request.status, JSON.stringify(before.request.error)).toBe("completed");
  const revision = before.request.result.revision as string;
  const key = randomUUID();
  const editArgs = {
    ...scope,
    project_id: projectId,
    expected_revision: revision,
    request_id: key,
    actions: [{ kind: "text.add", value: { text: "Agent live title", frame: 0 } }],
  };
  const edit = await mcpTool(request, token, "video_edit", editArgs);
  expect(edit.request.status, JSON.stringify(edit.request.error)).toBe("completed");
  expect(edit.request.result.status).toBe("committed");
  const retry = await mcpTool(request, token, "video_edit", editArgs);
  expect(retry.request.id).toBe(edit.request.id);

  const timeline = await mcpTool(request, token, "timeline_inspect", scope);
  expect(
    timeline.request.result.items.filter(
      (item: { text?: string }) => item.text === "Agent live title",
    ),
  ).toHaveLength(1);
  await expect(page.getByText("Agent live title", { exact: true }).first()).toBeVisible();

  const preview = await mcpPreview(request, token, {
    ...scope,
    project_id: projectId,
    expected_revision: edit.request.result.after_revision,
    frame: 0,
  });
  expect(preview.receipt.result.provenance).toContain("composited export renderer");
  const revealed = await mcpTool(request, token, "editor_reveal", {
    ...scope,
    project_id: projectId,
    expected_revision: edit.request.result.after_revision,
    frame: 1,
    item_id: edit.request.result.changed_ids[0],
  });
  expect(revealed.request.result.view_state_only).toBe(true);
  expect(revealed.request.result.playhead_frame).toBe(1);

  const stale = await mcpTool(request, token, "video_edit", {
    ...editArgs,
    request_id: randomUUID(),
  });
  expect(stale.request.status).toBe("failed");
  expect(stale.request.error.code).toBe("stale_revision");

  const history = await mcpTool(request, token, "editor_history_inspect", scope);
  expect(history.request.result.can_undo_agent_change).toBe(true);
  const undo = await mcpTool(request, token, "editor_history_undo", {
    ...scope,
    project_id: projectId,
    expected_revision: edit.request.result.after_revision,
    request_id: randomUUID(),
  });
  expect(undo.request.result.status).toBe("undone");
  const afterUndo = await mcpTool(request, token, "timeline_inspect", scope);
  expect(
    afterUndo.request.result.items.some(
      (item: { text?: string }) => item.text === "Agent live title",
    ),
  ).toBe(false);
  const redo = await mcpTool(request, token, "editor_history_redo", {
    ...scope,
    project_id: projectId,
    expected_revision: undo.request.result.after_revision,
    request_id: randomUUID(),
  });
  expect(redo.request.result.status).toBe("redone");
  const styled = await mcpTool(request, token, "video_edit", {
    ...scope,
    project_id: projectId,
    expected_revision: redo.request.result.after_revision,
    request_id: randomUUID(),
    actions: [
      {
        kind: "text.style",
        target_id: edit.request.result.changed_ids[0],
        value: { color: "#ff0000", font_size: 48, font_family: "Georgia" },
      },
    ],
  });
  expect(styled.request.result.status, JSON.stringify(styled.request.error)).toBe("committed");

  const capture = await mcpTool(request, token, "style_capture", scope);
  expect(capture.request.result.definition.typography).toMatchObject({
    color: "#ff0000",
    font_size: 48,
    font_family: "Georgia",
  });
  const missingStyleTarget = await mcpTool(request, token, "style_preview", {
    ...scope,
    project_id: projectId,
    expected_revision: styled.request.result.after_revision,
    request_id: randomUUID(),
    frame: 0,
    target_ids: ["missing-text"],
    definition: capture.request.result.definition,
  });
  expect(missingStyleTarget.request.status).toBe("failed");
  expect(missingStyleTarget.request.error.code).toBe("missing_target");
  const stylePreview = await mcpPreview(
    request,
    token,
    {
      ...scope,
      project_id: projectId,
      expected_revision: styled.request.result.after_revision,
      request_id: randomUUID(),
      frame: 0,
      definition: {
        ...capture.request.result.definition,
        typography: { color: "#0000ff", font_size: 72 },
      },
    },
    "style_preview",
  );
  expect(stylePreview.receipt.result.provenance).toContain("live project unchanged");
  expect((await mcpTool(request, token, "editor_context", scope)).request.result.revision).toBe(
    styled.request.result.after_revision,
  );
  const savedBlock = await mcpTool(request, token, "library_save", {
    ...scope,
    project_id: projectId,
    expected_revision: styled.request.result.after_revision,
    request_id: randomUUID(),
    name: "Reusable title",
    target_ids: [edit.request.result.changed_ids[0]],
    slots: [{ name: "heading", target_id: edit.request.result.changed_ids[0], max_characters: 24 }],
  });
  expect(savedBlock.request.status, JSON.stringify(savedBlock.request.error)).toBe("completed");
  const savedEntry = savedBlock.request.result.entry;
  const tooLong = await mcpTool(request, token, "library_apply", {
    ...scope,
    project_id: projectId,
    expected_revision: styled.request.result.after_revision,
    request_id: randomUUID(),
    entry_id: savedEntry.id,
    version: savedEntry.version,
    fills: { heading: "This is far too long for the explicitly bounded slot" },
  });
  expect(tooLong.request.status).toBe("failed");
  expect((await mcpTool(request, token, "editor_context", scope)).request.result.revision).toBe(
    styled.request.result.after_revision,
  );
  const appliedBlock = await mcpTool(request, token, "library_apply", {
    ...scope,
    project_id: projectId,
    expected_revision: styled.request.result.after_revision,
    request_id: randomUUID(),
    entry_id: savedEntry.id,
    version: savedEntry.version,
    fills: { heading: "Replacement title" },
  });
  expect(appliedBlock.request.status, JSON.stringify(appliedBlock.request.error)).toBe("completed");
  const blockItems = (await mcpTool(request, token, "timeline_inspect", scope)).request.result
    .items;
  expect(
    blockItems.filter((item: { text?: string }) => item.text === "Agent live title"),
  ).toHaveLength(1);
  expect(
    blockItems.filter((item: { text?: string }) => item.text === "Replacement title"),
  ).toHaveLength(1);
  const undoBlock = await mcpTool(request, token, "editor_history_undo", {
    ...scope,
    project_id: projectId,
    expected_revision: appliedBlock.request.result.after_revision,
    request_id: randomUUID(),
  });
  expect(undoBlock.request.result.status).toBe("undone");
  const stored = await mcpTool(request, token, "library_inspect", {
    ...scope,
    entry_id: savedEntry.id,
  });
  expect(stored.request.result.entries[0].version).toBe(savedEntry.version);
  const preference = await mcpTool(request, token, "preferences_set", {
    workspace_id: workspace.id,
    expected_revision: 0,
    preference: {
      project_id: "",
      context: "",
      editor_kind: "video",
      rule: "Use simple captions",
      source_instruction: "Always use simple captions",
      enabled: true,
    },
  });
  expect(preference.result.saved.revision).toBe(1);
  await page.getByRole("banner").getByRole("button", { name: "Assistant", exact: true }).click();
  const assistant = page.getByRole("dialog", { name: /^(Assistant|Preferences)$/ });
  const chat = page.getByTestId("editor-chat");
  await expect(chat).toBeVisible();
  async function openPreferences() {
    await assistant.getByRole("button", { name: "More options", exact: true }).press("Enter");
    await page.getByRole("menuitem", { name: "Preferences", exact: true }).press("Enter");
  }
  await openPreferences();
  const memory = page.getByTestId("editor-preferences");
  await expect(memory.getByText("Use simple captions", { exact: true })).toBeVisible();
  await memory.getByRole("button", { name: "Edit", exact: true }).click();
  await memory.getByRole("textbox").fill("Use large, simple captions");
  await memory.getByRole("button", { name: "Save", exact: true }).click();
  await expect(memory.getByText("Use large, simple captions", { exact: true })).toBeVisible();
  await page
    .locator("[data-sonner-toast]")
    .getByRole("button", { name: "Undo", exact: true })
    .click();
  await expect(memory.getByText("Use simple captions", { exact: true })).toBeVisible();
  await chat.getByRole("button", { name: "Style", exact: true }).click();
  await page.getByRole("option", { name: "Clean demo", exact: true }).click();
  await expect(chat.getByRole("button", { name: "Style", exact: true })).toContainText(
    "Clean demo",
  );
  await assistant.getByRole("button", { name: "Close", exact: true }).click();
  await expect(assistant).toBeHidden();
  async function openPhoneAssistant() {
    await page
      .getByRole("navigation", { name: "Editor panels", exact: true })
      .getByRole("button", { name: "Media", exact: true })
      .click();
    await page.getByRole("menuitem", { name: /^Project menu:/ }).click();
    await page.getByRole("menuitem", { name: "Assistant", exact: true }).click();
  }

  const desktopViewport = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await openPhoneAssistant();
  await expect(memory.getByText("Use simple captions", { exact: true })).toBeVisible();
  await assistant.getByRole("button", { name: "Back", exact: true }).press("Enter");
  await expect(memory).toBeHidden();
  await expect(chat.getByRole("textbox")).toBeInViewport({ ratio: 1 });
  await expect(chat.getByRole("button", { name: "Send", exact: true })).toBeInViewport({
    ratio: 1,
  });
  await assistant.getByRole("button", { name: "Close", exact: true }).click();
  await page.setViewportSize(desktopViewport);

  const bytes = (
    await readFile(
      fileURLToPath(new URL("./fixtures/product-screenshots/lisbon-tram.png", import.meta.url)),
    )
  ).toString("base64");
  await page.evaluate(async (encoded) => {
    const root = await navigator.storage.getDirectory();
    const imports = await root.getDirectoryHandle("test-imports", { create: true });
    const handle = await imports.getFileHandle("lisbon-tram.png", { create: true });
    const writable = await handle.createWritable();
    await writable.write(Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)));
    await writable.close();
    Object.defineProperty(window, "showOpenFilePicker", {
      configurable: true,
      value: async () => [handle],
    });
  }, bytes);
  await page.getByRole("button", { name: "Import media", exact: true }).click();
  await expect
    .poll(
      async () =>
        (await mcpTool(request, token, "media_library", scope)).request.result.media?.[0]
          ?.preparation_status,
    )
    .toBe("ready");
  const imported = await mcpTool(request, token, "media_library", scope);
  const mediaID = imported.request.result.media[0].media_id;
  const source = await mcpPreview(
    request,
    token,
    { ...scope, media_id: mediaID, time_seconds: 0 },
    "media_frame",
  );
  expect(source.receipt.result.provenance).toContain("source media frame");
  const analysis = await mcpTool(request, token, "media_analysis_status", {
    ...scope,
    media_id: mediaID,
  });
  expect(analysis.request.status, JSON.stringify(analysis.request.error)).toBe("completed");
  expect(analysis.request.result.status).toBe("unsupported");
  const rejectedAnalysis = await mcpTool(request, token, "media_analyze", {
    ...scope,
    project_id: projectId,
    expected_revision: imported.request.result.revision,
    media_id: mediaID,
  });
  expect(rejectedAnalysis.request.error.code).toBe("unsupported");
  const videoBytes = (
    await readFile(fileURLToPath(new URL("../../assets/demos/video-editor.mp4", import.meta.url)))
  ).toString("base64");
  await page.evaluate(async (encoded) => {
    const root = await navigator.storage.getDirectory();
    const imports = await root.getDirectoryHandle("test-imports", { create: true });
    const handle = await imports.getFileHandle("video-editor.mp4", { create: true });
    const writable = await handle.createWritable();
    await writable.write(Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)));
    await writable.close();
    Object.defineProperty(window, "showOpenFilePicker", {
      configurable: true,
      value: async () => [handle],
    });
  }, videoBytes);
  await page.getByRole("button", { name: "Import media", exact: true }).click();
  await expect
    .poll(async () => {
      const library = await mcpTool(request, token, "media_library", scope);
      return library.request.result.media.find(
        (entry: { file_name: string }) => entry.file_name === "video-editor.mp4",
      )?.preparation_status;
    })
    .toBe("ready");
  const withVideo = await mcpTool(request, token, "media_library", scope);
  const videoSource = withVideo.request.result.media.find(
    (entry: { file_name: string }) => entry.file_name === "video-editor.mp4",
  );
  expect(videoSource.duration_seconds).toBeGreaterThan(0);
  const visualStatus = await mcpTool(request, token, "scene_analysis_status", {
    ...scope,
    media_id: videoSource.media_id,
  });
  expect(visualStatus.request.result.media_id).toBe(videoSource.media_id);
  const visualSearch = await mcpTool(request, token, "scene_search", {
    ...scope,
    query: "a tram on a street",
    media_id: videoSource.media_id,
  });
  expect(visualSearch.request.result.ranker).toBe("keyword_fuzzy");
  if (visualStatus.request.result.status === "unavailable") {
    expect(visualSearch.request.result.missing_analysis_media_ids).toContain(videoSource.media_id);
    const visualInspect = await mcpTool(request, token, "scene_inspect", {
      ...scope,
      media_id: videoSource.media_id,
    });
    expect(visualInspect.request.result.coverage).toBe("not_analyzed");
  }
  const speechCoverage = await mcpTool(request, token, "media_search", {
    ...scope,
    query: "an untranscribed phrase",
  });
  expect(
    speechCoverage.request.result.coverage.some(
      (entry: { media_id: string; status: string }) =>
        entry.media_id === videoSource.media_id && entry.status !== "transcribed",
    ),
  ).toBe(true);
  const storyboard = await mcpPreview(
    request,
    token,
    {
      ...scope,
      media_id: videoSource.media_id,
      samples: 3,
    },
    "media_storyboard",
  );
  expect(storyboard.receipt.result.times_seconds).toHaveLength(3);
  expect(storyboard.receipt.result.failed_times_seconds).toBeUndefined();
  const tone = testToneWAV().toString("base64");
  await page.evaluate(async (encoded) => {
    const root = await navigator.storage.getDirectory();
    const imports = await root.getDirectoryHandle("test-imports", { create: true });
    const handle = await imports.getFileHandle("tone.wav", { create: true });
    const writable = await handle.createWritable();
    await writable.write(Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)));
    await writable.close();
    Object.defineProperty(window, "showOpenFilePicker", {
      configurable: true,
      value: async () => [handle],
    });
  }, tone);
  await page.getByRole("button", { name: "Import media", exact: true }).click();
  await expect
    .poll(async () => {
      const library = await mcpTool(request, token, "media_library", scope);
      return library.request.result.media.find(
        (entry: { file_name: string }) => entry.file_name === "tone.wav",
      )?.preparation_status;
    })
    .toBe("ready");
  const withTone = await mcpTool(request, token, "media_library", scope);
  const toneID = withTone.request.result.media.find(
    (entry: { file_name: string }) => entry.file_name === "tone.wav",
  ).media_id;
  const beforeAudio = await mcpTool(request, token, "timeline_inspect", scope);
  const audioTrack = beforeAudio.request.result.tracks.find(
    (entry: { kind: string }) => entry.kind === "audio",
  );
  expect(audioTrack?.id).toBeTruthy();
  const insertedAudio = await mcpTool(request, token, "video_edit", {
    ...scope,
    project_id: projectId,
    expected_revision: beforeAudio.request.result.revision,
    request_id: randomUUID(),
    actions: [
      { kind: "media.insert", value: { media_id: toneID, frame: 0, track_id: audioTrack.id } },
    ],
  });
  expect(insertedAudio.request.result.status).toBe("committed");
  const audioResponse = await request.post("/mcp", {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      jsonrpc: "2.0",
      id: randomUUID(),
      method: "tools/call",
      params: {
        name: "preview_audio",
        arguments: {
          ...scope,
          project_id: projectId,
          expected_revision: insertedAudio.request.result.after_revision,
          start_frame: 0,
          end_frame: 30,
          include_audio: true,
        },
      },
    },
  });
  expect(audioResponse.ok()).toBeTruthy();
  let audioPayload = await audioResponse.json();
  expect(audioPayload.error).toBeUndefined();
  if (["queued", "leased"].includes(audioPayload.result.structuredContent.request.status)) {
    const requestID = audioPayload.result.structuredContent.request.id;
    await expect
      .poll(
        async () => {
          const statusResponse = await request.post("/mcp", {
            headers: { Authorization: `Bearer ${token}` },
            data: {
              jsonrpc: "2.0",
              id: randomUUID(),
              method: "tools/call",
              params: {
                name: "editor_work_status",
                arguments: { workspace_id: workspace.id, request_id: requestID },
              },
            },
          });
          expect(statusResponse.ok()).toBeTruthy();
          audioPayload = await statusResponse.json();
          return audioPayload.result.structuredContent.request.status;
        },
        { timeout: 30_000 },
      )
      .toBe("completed");
  }
  expect(
    audioPayload.result.structuredContent.request.status,
    JSON.stringify(audioPayload.result.structuredContent.request.error),
  ).toBe("completed");
  const audioBlock = audioPayload.result.content.find(
    (entry: { type: string }) => entry.type === "audio",
  );
  expect(audioBlock?.mimeType).toBe("audio/wav");
  const mixedAudio = Buffer.from(audioBlock.data, "base64");
  expect(mixedAudio.toString("ascii", 0, 4)).toBe("RIFF");
  expect(mixedAudio.toString("ascii", 8, 12)).toBe("WAVE");
  expect(mixedAudio.length).toBeGreaterThan(1000);
  const dataChunk = mixedAudio.indexOf(Buffer.from("data"));
  expect(dataChunk).toBeGreaterThan(0);
  const sampleStart = dataChunk + 8;
  const sampleEnd = Math.min(
    mixedAudio.length,
    sampleStart + mixedAudio.readUInt32LE(dataChunk + 4),
  );
  let peak = 0;
  for (let offset = sampleStart; offset + 1 < sampleEnd; offset += 2) {
    peak = Math.max(peak, Math.abs(mixedAudio.readInt16LE(offset)));
  }
  expect(peak).toBeGreaterThan(1000);
  const current = await mcpTool(request, token, "editor_context", scope);
  const graphics = await mcpTool(request, token, "video_edit", {
    ...scope,
    project_id: projectId,
    expected_revision: current.request.result.revision,
    request_id: randomUUID(),
    actions: [
      { kind: "shape.add", value: { kind: "ellipse", frame: 20 } },
      { kind: "marker.add", value: { frame: 20 } },
      {
        kind: "captions.import_srt",
        value: { srt: "1\n00:00:00,000 --> 00:00:01,000\nHello caption\n" },
      },
      {
        kind: "effect.add",
        target_id: edit.request.result.changed_ids[0],
        value: { kind: "gpu-brightness", params: { amount: 0.1 } },
      },
    ],
  });
  expect(graphics.request.result.status, JSON.stringify(graphics.request.error)).toBe("committed");
  const withCaptions = await mcpTool(request, token, "timeline_inspect", scope);
  const subtitle = withCaptions.request.result.items.find(
    (entry: { type: string }) => entry.type === "subtitle",
  );
  expect(subtitle?.id).toBeTruthy();
  const titleWithEffect = await mcpTool(request, token, "timeline_inspect", {
    ...scope,
    item_id: edit.request.result.changed_ids[0],
  });
  expect(
    titleWithEffect.request.result.items[0].effects.some(
      (entry: { effectId: string }) => entry.effectId === "gpu-brightness",
    ),
  ).toBe(true);
  const captions = await mcpTool(request, token, "timeline_inspect", {
    ...scope,
    item_id: subtitle.id,
  });
  const cueID = captions.request.result.items[0].cues[0].id;
  const correctedCaption = await mcpTool(request, token, "video_edit", {
    ...scope,
    project_id: projectId,
    expected_revision: graphics.request.result.after_revision,
    request_id: randomUUID(),
    actions: [
      {
        kind: "caption.set",
        target_id: subtitle.id,
        value: { cue_id: cueID, text: "Corrected caption" },
      },
    ],
  });
  expect(
    correctedCaption.request.result.status,
    JSON.stringify(correctedCaption.request.error),
  ).toBe("committed");
  const videoExport = await mcpTool(request, token, "export_start", {
    ...scope,
    project_id: projectId,
    expected_revision: correctedCaption.request.result.after_revision,
    request_id: randomUUID(),
    format: "webm",
  });
  expect(videoExport.request.status, JSON.stringify(videoExport.request.error)).toBe("completed");
  const videoExportID = videoExport.request.result.export_id;
  await expect
    .poll(
      async () => {
        const status = await mcpTool(request, token, "export_status", {
          ...scope,
          project_id: projectId,
          export_id: videoExportID,
        });
        return status.request.result.status;
      },
      { timeout: 90_000 },
    )
    .toBe("completed");
  const savedVideo = await mcpTool(request, token, "export_status", {
    ...scope,
    project_id: projectId,
    export_id: videoExportID,
  });
  expect(savedVideo.request.result.result.file_name).toMatch(/\.webm$/);
  expect(savedVideo.request.result.result.file_size).toBeGreaterThan(0);
  expect(savedVideo.request.result.result).toMatchObject({
    destination: "workspace_media",
    storage: "workspace_media",
    media_id: expect.any(String),
  });
  expect(savedVideo.request.result.revision).toBe(correctedCaption.request.result.after_revision);
  const duplicate = await mcpTool(request, token, "video_edit", {
    ...scope,
    project_id: projectId,
    expected_revision: correctedCaption.request.result.after_revision,
    request_id: randomUUID(),
    actions: [
      {
        kind: "clip.duplicate",
        target_id: edit.request.result.changed_ids[0],
        value: { include_linked: false, placement: "after" },
      },
    ],
  });
  expect(duplicate.request.result.status, JSON.stringify(duplicate.request.error)).toBe(
    "committed",
  );
  const duplicateID = duplicate.request.result.changed_ids[0];
  expect(duplicateID).not.toBe(edit.request.result.changed_ids[0]);
  const ripple = await mcpTool(request, token, "video_edit", {
    ...scope,
    project_id: projectId,
    expected_revision: duplicate.request.result.after_revision,
    request_id: randomUUID(),
    actions: [
      {
        kind: "clip.ripple_remove",
        target_id: duplicateID,
        value: { include_linked: false },
      },
    ],
  });
  expect(ripple.request.result.status, JSON.stringify(ripple.request.error)).toBe("committed");
  expect(ripple.request.result.changed_ids).toContain(duplicateID);
  const afterRipple = await mcpTool(request, token, "timeline_inspect", scope);
  expect(
    afterRipple.request.result.items.some((entry: { id: string }) => entry.id === duplicateID),
  ).toBe(false);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("[data-editor-status]")).toHaveAttribute("data-editor-status", "agent");
  const candidates = (await mcpTool(request, token, "library_search", scope)).request.result
    .entries;
  const foreignFavorite = candidates.find(
    (entry: { kind: string; favorite: boolean }) => entry.kind === "text" && !entry.favorite,
  );
  expect(foreignFavorite).toBeDefined();
  const inspectedFavorite = (
    await mcpTool(request, token, "library_inspect", { ...scope, entry_id: foreignFavorite.id })
  ).request.result.entries[0];
  await page.evaluate(
    async ({ id, name, recipe, scope }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open("openpost-video-library", 1);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction("entries", "readwrite");
        transaction.objectStore("entries").put({
          id,
          name,
          recipe,
          scope,
          collection: "Text",
          position: 0,
          favorite: true,
          favoriteOwnerID: "another-user",
        });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    },
    {
      id: foreignFavorite.id,
      name: foreignFavorite.name,
      recipe: inspectedFavorite.recipe,
      scope: workspace.id,
    },
  );
  await page.reload();
  await expect(page.locator("[data-document-menu]")).toBeVisible({ timeout: 30_000 });
  await openPhoneAssistant();
  await openPreferences();
  await expect(memory.getByText("Use simple captions", { exact: true })).toBeVisible();
  let reconnected: { id: string } | undefined;
  await expect
    .poll(async () => {
      reconnected = (
        await mcpTool(request, token, "editor_sessions", { workspace_id: workspace.id })
      ).sessions.find((entry: { project_id: string }) => entry.project_id === projectId);
      return reconnected?.id;
    })
    .toBeTruthy();
  if (!reconnected) throw new Error("The reloaded editor session is missing");
  const personalFavorites = (
    await mcpTool(request, token, "library_search", {
      workspace_id: workspace.id,
      session_id: reconnected.id,
      favorites_only: true,
    })
  ).request.result.entries;
  expect(personalFavorites.some((entry: { id: string }) => entry.id === foreignFavorite.id)).toBe(
    false,
  );
  const personalMetadata = await mcpTool(request, token, "preferences_get", {
    workspace_id: workspace.id,
    project_id: projectId,
    editor_kind: "video",
  });
  expect(
    personalMetadata.result.favorites.some(
      (entry: { entry_id: string; favorite: boolean }) =>
        entry.entry_id === foreignFavorite.id && entry.favorite,
    ),
  ).toBe(false);
});

test("MCP drives editor commands in batches and moves one tab across projects", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const auth = await registerUser(request, `editor-agent-volume-${randomUUID()}@example.com`);
  const workspace = (await createWorkspace(request, auth.token, "Video volume")) as { id: string };
  const tokenResponse = await request.post("/api/v1/api-tokens", {
    headers: { Authorization: `Bearer ${auth.token}` },
    data: {
      name: "Editor agent",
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
  await newVideo.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator("[data-document-menu]")).toBeVisible({ timeout: 30_000 });
  const projectId = new URL(page.url()).pathname.split("/").at(-1)!;

  let session: Record<string, any> | undefined;
  await expect
    .poll(async () => {
      const listed = await mcpTool(request, token, "editor_sessions", {
        workspace_id: workspace.id,
      });
      session = listed.sessions.find(
        (entry: { project_id: string }) => entry.project_id === projectId,
      );
      return session?.revision;
    })
    .toBeTruthy();
  expect(session).toMatchObject({ storage: "cloud", project_name: expect.any(String) });
  expect(session).not.toHaveProperty("tab_id");
  const scope = { workspace_id: workspace.id, session_id: session!.id };

  // A trivial read rides the long-poll relay instead of half-second short polling.
  const timings: number[] = [];
  for (let index = 0; index < 8; index += 1) {
    const started = performance.now();
    const context = await mcpTool(request, token, "editor_context", scope);
    timings.push(performance.now() - started);
    expect(context.request.status).toBe("completed");
  }
  const median = timings.toSorted((left, right) => left - right)[timings.length / 2]!;
  console.log(`editor_context round trips (ms): ${timings.map(Math.round).join(", ")}`);
  expect(median).toBeLessThan(400);

  const commands = await mcpTool(request, token, "editor_reference", {
    ...scope,
    editor_kind: "video",
    kind: "command",
    query: "track",
  });
  const trackSet = commands.request.result.commands.find((line: string) =>
    line.startsWith("track.set:"),
  );
  expect(trackSet).toContain("locked?: boolean");
  const guide = await mcpTool(request, token, "editor_reference", {
    workspace_id: workspace.id,
    editor_kind: "video",
    kind: "guide",
  });
  expect(guide.entries.map((entry: { name: string }) => entry.name)).toContain("batches");

  const before = await mcpTool(request, token, "editor_context", scope);
  const batch = await mcpTool(request, token, "video_edit", {
    ...scope,
    project_id: projectId,
    expected_revision: before.request.result.revision,
    request_id: randomUUID(),
    actions: [
      { kind: "text.add", ref: "title", value: { text: "Batch title", frame: 0 } },
      { kind: "marker.set", args: { frame: 15, label: "Hook" } },
      {
        kind: "keyframes.add",
        args: { itemId: "$title.id", property: "opacity", frame: 10, value: 0.4 },
      },
      {
        kind: "keyframes.setEasing",
        args: { itemId: "$title.id", keys: [{ property: "opacity", frame: 10 }], easing: "smooth" },
      },
      { kind: "motion.applyPreset", args: { itemIds: ["$1.id"], presetId: "fade-in" } },
    ],
  });
  expect(batch.request.status, JSON.stringify(batch.request.error)).toBe("completed");
  expect(batch.request.result.status).toBe("committed");
  const titleId = batch.request.result.results[0].id;
  expect(batch.request.result.results[3].segments).toBe(1);
  await expect(page.getByText("Batch title", { exact: true }).first()).toBeVisible();

  const invalid = await mcpTool(request, token, "video_edit", {
    ...scope,
    project_id: projectId,
    expected_revision: batch.request.result.after_revision,
    request_id: randomUUID(),
    actions: [{ kind: "motion.applyPreset", args: { itemIds: [titleId], presetId: "spin" } }],
  });
  expect(invalid.request.status).toBe("failed");
  expect(invalid.request.error.message).toContain("actions[0].args.presetId");

  const inspected = await mcpTool(request, token, "item_inspect", { ...scope, item_id: titleId });
  expect(inspected.request.result.sections[0].id).toBe("text");
  expect(inspected.request.result.keyframes.opacity).toBeDefined();
  const timeline = await mcpTool(request, token, "timeline_inspect", scope);
  expect(timeline.request.result.stacking).toContain("top to bottom");
  expect(timeline.request.result.tracks[0]).toHaveProperty("label");

  // A human undo in the editor is reflected in the agent history.
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect
    .poll(async () => {
      const history = await mcpTool(request, token, "editor_history_inspect", scope);
      return history.request.result.latest_agent_change?.undone;
    })
    .toBe(true);

  // One tab works through several projects with the same session.
  const created = await mcpTool(request, token, "project_create", {
    ...scope,
    request_id: randomUUID(),
    name: "Vertical clip",
    width: 1080,
    height: 1920,
  });
  expect(created.request.status, JSON.stringify(created.request.error)).toBe("completed");
  const verticalId = created.request.result.project_id;
  await expect
    .poll(
      async () => {
        const context = await mcpTool(request, token, "editor_context", scope);
        return context.request.status === "completed"
          ? `${context.request.result.project_id}:${context.request.result.canvas.width}x${context.request.result.canvas.height}`
          : context.request.status;
      },
      { timeout: 60_000 },
    )
    .toBe(`${verticalId}:1080x1920`);
  const reopened = await mcpTool(request, token, "project_open", {
    ...scope,
    request_id: randomUUID(),
    project_id: projectId,
  });
  expect(reopened.request.result.status).toBe("opening");
  await expect
    .poll(
      async () => {
        const context = await mcpTool(request, token, "editor_context", scope);
        return context.request.result?.project_id ?? context.request.status;
      },
      { timeout: 60_000 },
    )
    .toBe(projectId);
  const sessions = await mcpTool(request, token, "editor_sessions", {
    workspace_id: workspace.id,
  });
  expect(
    sessions.sessions.filter((entry: { id: string }) => entry.id === session!.id),
  ).toHaveLength(1);
});

test("MCP organises the connected folder, assembles from it and keeps moved clips playing", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const auth = await registerUser(request, `editor-agent-folder-${randomUUID()}@example.com`);
  const workspace = (await createWorkspace(request, auth.token, "Video folder")) as { id: string };
  const tokenResponse = await request.post("/api/v1/api-tokens", {
    headers: { Authorization: `Bearer ${auth.token}` },
    data: {
      name: "Editor agent",
      current_password: password,
      scope: "mcp:full",
      workspace_id: workspace.id,
    },
  });
  expect(tokenResponse.ok()).toBeTruthy();
  const token = ((await tokenResponse.json()) as { token: string }).token;
  // The browser's private storage stands in for the folder a person picks.
  await page.addInitScript(() => {
    for (const name of ["queryPermission", "requestPermission"])
      Object.defineProperty(FileSystemHandle.prototype, name, {
        configurable: true,
        value: async () => "granted",
      });
    Object.defineProperty(window, "showDirectoryPicker", {
      configurable: true,
      value: async () =>
        (await navigator.storage.getDirectory()).getDirectoryHandle("footage", { create: true }),
    });
  });
  await authenticatePage(page, auth.token);
  await page.goto("/video-editor");
  const video = (
    await readFile(fileURLToPath(new URL("../../assets/demos/video-editor.mp4", import.meta.url)))
  ).toString("base64");
  await page.evaluate(async (encoded) => {
    const footage = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle("footage", { create: true });
    for (const name of ["IMG_0001.mp4", "IMG_0002.mp4"]) {
      const writable = await (await footage.getFileHandle(name, { create: true })).createWritable();
      await writable.write(Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0)));
      await writable.close();
    }
  }, video);
  await page.getByRole("button", { name: "New video", exact: true }).click();
  const newVideo = page.getByRole("dialog", { name: "New video" });
  await newVideo.getByRole("radio", { name: "This device" }).check();
  await newVideo.getByRole("button", { name: "Choose folder" }).click();
  await newVideo.getByRole("button", { name: "Create", exact: true }).click();
  await expect(page.locator("[data-document-menu]")).toBeVisible({ timeout: 30_000 });

  const editorReady = () =>
    expect
      .poll(
        async () =>
          (await mcpTool(request, token, "editor_sessions", { workspace_id: workspace.id }))
            .sessions.length,
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
  // With one open editor no call needs ids, so an agent sends only the command.
  const command = async (kind: string, args: Record<string, unknown>) => {
    const reply = await mcpTool(request, token, "video_edit", { actions: [{ kind, args }] });
    expect(reply.request.status, JSON.stringify(reply.request.error)).toBe("completed");
    return reply.request.result.results[0] as Record<string, any>;
  };
  await editorReady();

  const help = await mcpTool(request, token, "editor_reference", {
    query: "folder",
    kind: "recipe",
  });
  expect(help.entries[0].name).toBe("Organise the connected folder");
  const start = await mcpTool(request, token, "editor_context", {});
  expect(start.request.result.folder.files).toEqual(["IMG_0001.mp4", "IMG_0002.mp4"]);
  const listed = await command("media.listFolder", {});
  expect(listed.files.map((file: { path: string }) => file.path)).toEqual([
    "IMG_0001.mp4",
    "IMG_0002.mp4",
  ]);
  const organised = await command("media.organizeFolder", {
    moves: [
      { from: "IMG_0001.mp4", to: "day-1/opening.mp4" },
      { from: "IMG_0002.mp4", to: "day-1/" },
    ],
  });
  expect(organised.completed).toBe(true);
  const imported = await command("media.importFolder", { path: "day-1" });
  expect(imported.imported.map((file: { path: string }) => file.path)).toEqual([
    "day-1/IMG_0002.mp4",
    "day-1/opening.mp4",
  ]);
  await command("timeline.assemble", {
    segments: [{ media: "day-1/opening.mp4", in: 0, seconds: 2 }],
  });

  // Move the file under the clip that is now on the timeline.
  const programVideo = page.locator("[data-video-preview] video").first();
  const playable = () =>
    programVideo.evaluate(async (element: HTMLVideoElement) => {
      const bytes = await fetch(element.src).then(
        (response) => response.arrayBuffer().then((buffer) => buffer.byteLength),
        () => 0,
      );
      return bytes > 0 && element.error === null && element.readyState >= 2;
    });
  await expect.poll(playable, { timeout: 30_000 }).toBe(true);
  let moved: Record<string, any> = {};
  await expect
    .poll(
      async () => {
        const reply = await mcpTool(request, token, "video_edit", {
          actions: [
            {
              kind: "media.organizeFolder",
              args: { moves: [{ from: "day-1/opening.mp4", to: "final/title.mp4" }] },
            },
          ],
        });
        moved = reply.request.result?.results[0] ?? {};
        return reply.request.error?.message ?? "moved";
      },
      { timeout: 60_000 },
    )
    .toBe("moved");
  expect(moved.moved[0].media_ids).toHaveLength(1);
  await expect.poll(playable, { timeout: 15_000 }).toBe(true);
  await mcpPreview(request, token, { frame: 15 });

  const context = (await mcpTool(request, token, "editor_context", {})).request.result;
  const started = await mcpTool(request, token, "export_start", {
    expected_revision: context.revision,
    format: "mp4",
    destination: "project",
  });
  expect(started.request.status, JSON.stringify(started.request.error)).toBe("completed");
  await expect
    .poll(
      async () => {
        const job = (
          await mcpTool(request, token, "export_status", {
            export_id: started.request.result.export_id,
          })
        ).request.result;
        return job.error ?? job.status;
      },
      { timeout: 60_000 },
    )
    .toBe("completed");

  await expect
    .poll(
      async () => (await mcpTool(request, token, "editor_context", {})).request.result.save_state,
    )
    .toBe("saved");
  await page.reload();
  await expect(page.locator("[data-document-menu]")).toBeVisible({ timeout: 30_000 });
  await expect.poll(playable, { timeout: 30_000 }).toBe(true);
  await page.getByRole("button", { name: "Play", exact: true }).first().click();
  await expect
    .poll(() => programVideo.evaluate((element: HTMLVideoElement) => element.currentTime))
    .toBeGreaterThan(0.2);
});
