import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { execute } from "./database";
import { expect, test } from "@playwright/test";
import {
  addWorkspaceMember,
  authenticatePage,
  createPublication,
  createWorkspace,
  registerUser,
} from "./helpers";

test.describe("ideate", () => {
  test.use({ reducedMotion: "reduce" });

  const sql = (value: string) => `'${value.replaceAll("'", "''")}'`;

  test("Ideate restores edited alternatives and explicitly selects one draft", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const email = `ideate-${randomUUID()}@example.com`;
    const auth = await registerUser(request, email);
    const workspace = await createWorkspace(request, auth.token, "Ideate review");
    const accountID = randomUUID(),
      buildID = randomUUID();
    const now = new Date().toISOString();
    const direction = {
      canonical_text: "The editor is faster.",
      factual_kernel: ["The editor is faster."],
      thesis: "A faster editor.",
      outcome: "shares",
      audience: "Builders",
      angle: "The improvement",
      route: "thesis_led",
      claims: [],
      media: { treatment: "none", role: "none", brief: "Text is sufficient." },
      destinations: [
        {
          account_id: accountID,
          include: true,
          reason: "Selected by the author.",
        },
      ],
    };
    const options = ["The result", "The observation", "The lesson", "The update"].map(
      (label, index) => ({
        id: `option-${index + 1}`,
        label,
        canonical_text: `${label}: the editor is faster.`,
        direction,
        destinations: [
          {
            account_id: accountID,
            platform: "x",
            objective: "shares",
            archetype: "principle",
            output_profile: "x.post",
            preview: label,
            segments: [{ body: `${label}: the editor is faster.` }],
            media: direction.media,
            claims: [],
            warnings: [],
            follow_up_notes: [],
          },
        ],
        skipped: [],
        review_flags: [],
      }),
    );
    const input = {
      idea: "The editor is faster.",
      option_count: 4,
      direction: {},
      destination_policy: "require_all",
      destinations: [
        {
          account_id: accountID,
          platform: "x",
          label: "Review founder",
          voice: { definition: {} },
          allowed_output_profiles: [
            {
              key: "x.post",
              text_limit: 280,
              max_segments: 1,
              media_max_count: 4,
              allowed_mimes: ["image/*"],
            },
          ],
        },
      ],
    };
    execute(`
      INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active)
        VALUES (${sql(accountID)},${sql(workspace.id)},${sql(accountID)},'x',${sql(accountID)},'review-founder','\\x00',true);
      INSERT INTO publication_builds (id,workspace_id,created_by_id,state,phase,revision,idempotency_key,request_fingerprint,authority_json,request_json,result_json,created_at,updated_at)
        VALUES (${sql(buildID)},${sql(workspace.id)},(SELECT id FROM users WHERE email=${sql(email)}),'ready','ready',1,${sql(buildID)},'fixture',
          jsonb_build_object('UserID',(SELECT id FROM users WHERE email=${sql(email)}),'WorkspaceID',${sql(workspace.id)},'AssuredAt',${sql(now)}),
          ${sql(JSON.stringify({ input }))},${sql(JSON.stringify({ canonical_text: "", sources: [], direction, destinations: [], options, skipped: [], review_flags: [] }))},${sql(now)},${sql(now)});
    `);
    await authenticatePage(page, auth.token);
    await page.goto(`/ideate?build=${buildID}`);
    const choices = page.getByRole("button", {
      name: "Use this post",
      exact: true,
    });
    await expect(choices).toHaveCount(4);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.reload();
    await expect(choices).toHaveCount(4);
    await page.getByRole("button", { name: "Edit post text", exact: true }).first().click();
    const text = page.getByRole("textbox", { name: "Post text", exact: true });
    await text.fill("The editor now keeps up with me.");
    await expect
      .poll(async () => {
        const response = await request.get(`/api/v1/publication-builds/${buildID}`, {
          headers: { Authorization: `Bearer ${auth.token}` },
        });
        return (await response.json()).result.options[0].destinations[0].segments[0].body;
      })
      .toBe("The editor now keeps up with me.");
    await page.reload();
    await expect(page.getByText("The editor now keeps up with me.", { exact: true })).toBeVisible();
    await choices.first().focus();
    await choices.first().press("Enter");
    await expect(page).toHaveURL(/\/publications\//);
    const response = await request.get(`/api/v1/publications/${page.url().split("/").at(-1)}`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    const publication = await response.json();
    expect(publication.status).toBe("draft");
    expect(publication.renditions[0].segments[0].body).toBe("The editor now keeps up with me.");
  });

  test("clients play and approve submitted videos without entering authoring", async ({
    page,
    request,
  }) => {
    const owner = await registerUser(request, `review-owner-${randomUUID()}@example.com`);
    const clientEmail = `review-client-${randomUUID()}@example.com`;
    const reviewer = await registerUser(request, clientEmail);
    const workspace = await createWorkspace(request, owner.token, "Client review");
    const accountID = randomUUID();
    execute(
      `INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES(${sql(accountID)},${sql(workspace.id)},${sql(accountID)},'x',${sql(accountID)},'client-brand','\\x00',true); INSERT INTO workspace_members(workspace_id,user_id,role,status) VALUES(${sql(workspace.id)},(SELECT id FROM users WHERE email=${sql(clientEmail)}),'approver','active');`,
    );
    const headers = { Authorization: `Bearer ${owner.token}` };
    const upload = await request.post("/api/v1/media/upload", {
      headers,
      multipart: {
        workspace_id: workspace.id,
        file: {
          name: "product-demo.mp4",
          mimeType: "video/mp4",
          buffer: await readFile(
            new URL("./fixtures/product-screenshots/study-sos-demo.mp4", import.meta.url),
          ),
        },
      },
    });
    expect(upload.ok(), await upload.text()).toBe(true);
    const { id: videoID } = await upload.json();
    const post = await createPublication(
      request,
      owner.token,
      workspace.id,
      "Offline drafts are now available.",
      {
        title: "Release approval",
        social_account_ids: [accountID],
        mediaIDs: [videoID],
      },
    );
    await authenticatePage(page, owner.token);
    await page.goto(`/publications/${post.id}?workspace_id=${workspace.id}`);
    await page.getByRole("button", { name: "Post settings", exact: true }).click();
    await page.getByRole("button", { name: "Send to client", exact: true }).click();
    const ownerReview = page.getByRole("dialog", { name: "Client review", exact: true });
    await expect(ownerReview.getByText(clientEmail, { exact: true })).toBeVisible();
    await ownerReview
      .getByRole("textbox", { name: "Note to the client", exact: true })
      .fill("Please check the launch claim.");
    await ownerReview.getByRole("button", { name: "Send to client", exact: true }).click();
    await expect(ownerReview.getByText(/^Waiting for /)).toBeVisible();
    await ownerReview.getByRole("button", { name: "Close", exact: true }).click();
    await authenticatePage(page, reviewer.token);
    await page.goto("/ideate");
    await expect(page).toHaveURL(/\/publications$/);
    await expect(page.getByTestId("ideate-page")).toHaveCount(0);
    await expect(page.getByTestId("sidebar-new-post")).toHaveCount(0);
    await page.goto(`/publications/${post.id}?workspace_id=${workspace.id}`);
    await page.getByRole("button", { name: "Awaiting client approval", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Client review", exact: true })
      .getByRole("link", { name: "Open review", exact: true })
      .click();
    await expect(page).toHaveURL(/\/review\?/);
    const item = page
      .getByRole("listitem")
      .filter({ hasText: "Offline drafts are now available." });
    const preview = item.getByTestId("composer-account-preview").first();
    await expect(
      preview.getByText("Offline drafts are now available.", { exact: true }),
    ).toBeVisible();
    const video = preview.locator("video");
    const play = preview.getByRole("button", { name: "Play video", exact: true });
    await expect(play).toBeVisible();
    await expect(video).toHaveJSProperty("paused", true);
    await play.press("Enter");
    await expect(video).toHaveJSProperty("controls", true);
    await expect
      .poll(() => video.evaluate((element: HTMLVideoElement) => element.currentTime))
      .toBeGreaterThan(0.1);
    await item.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(item.getByText("Approved", { exact: true })).toBeVisible();
    const checked = await request.get(`/api/v1/publications/${post.id}`, {
      headers: { Authorization: `Bearer ${owner.token}` },
    });
    const approved = await checked.json();
    expect(approved.review_state).toBe("approved");
    expect(approved.status).toBe("draft");
    expect(Number(execute(`SELECT count(*) FROM jobs WHERE scope_id=${sql(post.id)};`))).toBe(0);
  });
});

test.describe("custom prompts", () => {
  test("Random stays within the prompt search and clears a stale pick", async ({
    page,
    request,
  }) => {
    const owner = await registerUser(request, `pick-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, owner.token, "Studio");
    const text = "What did you learn from making your first vase?";
    const example = "My first porcelain vase cracked in the kiln.";
    const create = await request.post("/api/v1/prompts", {
      headers: { Authorization: `Bearer ${owner.token}` },
      data: { workspace_id: workspace.id, text, example, category: "Developer" },
    });
    expect(create.ok()).toBe(true);
    await authenticatePage(page, owner.token);
    // A server-side random pick knows neither the search nor the custom-only filter.
    await page.route("**/api/v1/prompts/random?**", (route) =>
      route.fulfill({ json: { id: "another", text: "A different idea", is_built_in: true } }),
    );
    await page.goto("/prompts");
    const search = page.getByRole("searchbox", { name: "Search prompts" });
    const row = page.getByRole("listitem").filter({ hasText: text });
    await expect(row).toBeVisible();
    await expect(row).not.toContainText(example);
    const examples = page.getByRole("switch", { name: "Show examples" });
    await examples.click();
    await expect(row).toContainText(example);
    await examples.click();
    await expect(row).not.toContainText(example);
    await search.fill("porcelain");
    await expect(row).toContainText(example);
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    const random = page.getByRole("button", { name: "Random", exact: true });
    await random.click();
    const pick = page.getByRole("region", { name: "Writing prompt" });
    await expect(pick).toContainText(text);
    await expect(pick).toContainText(example);
    await search.fill("no-such-prompt");
    await expect(pick).toHaveCount(0);
    await expect(random).toBeDisabled();
    await page.getByRole("button", { name: "Clear search" }).first().click();
    await page.getByLabel("Category", { exact: true }).click();
    await page.getByRole("option", { name: "Custom prompts" }).click();
    await random.click();
    await expect(pick).toContainText(text);
    await pick.getByRole("button", { name: "New post" }).click();
    await expect(page.getByTestId("composer-prompt-note")).toContainText(text);
  });

  test("a workspace editor can read other authors' prompts without a dead delete action", async ({
    page,
    request,
  }) => {
    const owner = await registerUser(request, `author-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, owner.token, "Studio");
    const member = await addWorkspaceMember(
      request,
      owner.token,
      workspace.id,
      `writer-${randomUUID()}@example.com`,
      "editor",
    );
    const text = "Write about the spring exhibition.";
    const create = await request.post("/api/v1/prompts", {
      headers: { Authorization: `Bearer ${owner.token}` },
      data: { workspace_id: workspace.id, text, example: "", category: "Developer" },
    });
    expect(create.ok()).toBe(true);
    await authenticatePage(page, member.token);
    await page.goto(`/prompts?workspace=${workspace.id}`);
    const row = page.getByRole("listitem").filter({ hasText: text });
    await expect(row).toBeVisible();
    await expect(row.getByRole("button", { name: "Delete prompt" })).toHaveCount(0);
  });

  test("public custom-prompt update preserves identity and rejects other actors and built-ins", async ({
    request,
  }) => {
    const owner = await registerUser(request, `prompt-owner-${randomUUID()}@example.com`);
    const other = await registerUser(request, `prompt-other-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, owner.token, "Prompt update owner");
    const otherWorkspace = await createWorkspace(request, other.token, "Prompt update other");
    const ownerHeaders = { Authorization: `Bearer ${owner.token}` };
    const otherHeaders = { Authorization: `Bearer ${other.token}` };
    const create = await request.post("/api/v1/prompts", {
      headers: ownerHeaders,
      data: {
        workspace_id: workspace.id,
        text: "Original prompt",
        example: "Original example",
        category: "Developer",
      },
    });
    expect(create.ok()).toBe(true);
    const originalResponse = await create.json();
    const { $schema: _schema, ...original } = originalResponse;
    const correction = { text: "Corrected Café 👋\nمرحبا", example: "", category: "Business" };
    const update = await request.put(`/api/v1/prompts/${original.id}`, {
      headers: ownerHeaders,
      data: correction,
    });
    expect(update.status()).toBe(200);
    expect(await update.json()).toEqual({ ...originalResponse, ...correction });
    const listURL = `/api/v1/prompts?workspace_id=${workspace.id}`;
    const listed = await (await request.get(listURL, { headers: ownerHeaders })).json();
    expect(listed.find((prompt: { id: string }) => prompt.id === original.id)).toEqual({
      ...original,
      ...correction,
    });
    const forbidden = await request.put(`/api/v1/prompts/${original.id}`, {
      headers: otherHeaders,
      data: { ...correction, text: "Wrong actor" },
    });
    expect(forbidden.status()).toBe(403);
    const invalid = await request.put(`/api/v1/prompts/${original.id}`, {
      headers: ownerHeaders,
      data: { ...correction, text: "   " },
    });
    expect(invalid.status()).toBe(400);
    const builtin = listed.find((prompt: { is_built_in: boolean }) => prompt.is_built_in);
    expect(builtin).toBeDefined();
    const protectedBuiltin = await request.put(`/api/v1/prompts/${builtin.id}`, {
      headers: ownerHeaders,
      data: correction,
    });
    expect(protectedBuiltin.status()).toBe(400);
    const foreignCreate = await request.post("/api/v1/prompts", {
      headers: otherHeaders,
      data: {
        workspace_id: otherWorkspace.id,
        text: "Foreign prompt",
        example: "",
        category: "Developer",
      },
    });
    expect(foreignCreate.ok()).toBe(true);
    const { $schema: _foreignSchema, ...foreign } = await foreignCreate.json();
    const crossWorkspace = await request.put(`/api/v1/prompts/${foreign.id}`, {
      headers: ownerHeaders,
      data: correction,
    });
    expect(crossWorkspace.status()).toBe(403);
    const after = await (await request.get(listURL, { headers: ownerHeaders })).json();
    expect(after.find((prompt: { id: string }) => prompt.id === original.id)).toEqual({
      ...original,
      ...correction,
    });
    expect(after.find((prompt: { id: string }) => prompt.id === builtin.id)).toEqual(builtin);
    const foreignAfter = await (
      await request.get(`/api/v1/prompts?workspace_id=${otherWorkspace.id}`, {
        headers: otherHeaders,
      })
    ).json();
    expect(foreignAfter.find((prompt: { id: string }) => prompt.id === foreign.id)).toEqual(
      foreign,
    );
  });

  test("opens account choices above the dialog and stays closed after a reload", async ({
    page,
    request,
  }) => {
    const auth = await registerUser(request, `write-ai-${randomUUID()}@example.com`);
    const workspace = await createWorkspace(request, auth.token, "Write with AI");
    await page.route("**/api/v1/publication-builds/config", (route) =>
      route.fulfill({ json: { available: true } }),
    );
    await authenticatePage(page, auth.token);
    await page.goto(`/?workspace_id=${workspace.id}`);
    const open = page.getByRole("button", { name: "Write with AI", exact: true });
    const dialog = page.getByTestId("ideate-dialog");
    const idea = dialog.getByLabel("What do you want to post about?");
    await open.click();
    await dialog.getByTestId("ideate-connect-account").click();
    await expect(page.getByTestId("composer-connect-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("composer-connect-dialog")).toBeHidden();
    await idea.fill("Glaze day");

    const accountID = randomUUID();
    execute(
      `INSERT INTO social_accounts (id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active) VALUES ('${accountID}','${workspace.id}','write-ai','bluesky','${accountID}','kiln-account','\\x00',true);`,
    );
    await page.reload();
    await expect(open).toBeVisible();
    await expect(dialog).toBeHidden();
    await open.click();
    await expect(idea).toHaveValue("Glaze day");
    await dialog.getByTestId("composer-account-control").click();
    // A real click fails when the dialog covers the list.
    const account = page.getByTestId("composer-account-row").filter({ hasText: "kiln-account" });
    await account.click();
    await expect(dialog.getByTestId("composer-account-control")).toContainText("kiln-account");
  });
});
