import type { components } from "@openpost/api-contract";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

export async function expectPostText(
  editor: Locator,
  text: string,
  options: { timeout?: number } = {},
) {
  await expect
    .poll(
      () =>
        editor.evaluate((element) => {
          function read(node: Node): string {
            if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
            if (node instanceof HTMLBRElement)
              return node.classList.contains("ProseMirror-trailingBreak") ? "" : "\n";
            return Array.from(node.childNodes, read).join("");
          }
          return Array.from(element.children, read).join("\n");
        }),
      options,
    )
    .toBe(text);
}

export const password = "password-1234";

function registrationHash(seed: string): number {
  let hash = 0;
  for (const char of seed) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return hash;
}

function registrationClientIP(seed: string): string {
  const hash = registrationHash(seed);
  return `198.18.${(hash >>> 8) & 255}.${hash & 255 || 1}`;
}

function registrationUsername(seed: string): string {
  return `e2e-${registrationHash(seed).toString(36)}`;
}

export async function registerUser(request: APIRequestContext, email: string) {
  const register = await request.post("/api/v1/auth/register", {
    headers: { "X-Forwarded-For": registrationClientIP(email) },
    data: { email, username: registrationUsername(email), password },
  });
  if (!register.ok()) {
    throw new Error(`registration failed with ${register.status()}: ${await register.text()}`);
  }

  const auth = await register.json();
  expect(auth.token).toBeTruthy();
  return auth as { token: string };
}

export async function createWorkspace(request: APIRequestContext, token: string, name: string) {
  const workspace = await request.post("/api/v1/workspaces", {
    headers: { Authorization: `Bearer ${token}` },
    data: { name },
  });
  if (!workspace.ok()) {
    throw new Error(
      `workspace creation failed with ${workspace.status()}: ${await workspace.text()}`,
    );
  }
  return workspace.json();
}

export async function assignBuiltInTheme(
  request: APIRequestContext,
  token: string,
  workspaceID: string,
  themeID: string,
): Promise<void> {
  const headers = { Authorization: `Bearer ${token}` };
  const available = await request.get("/api/v1/themes/available", {
    headers,
    params: { workspace_id: workspaceID, limit: 100 },
  });
  if (!available.ok()) {
    throw new Error(
      `available themes failed with ${available.status()}: ${await available.text()}`,
    );
  }

  const catalog = (await available.json()) as {
    items: Array<{ reference: { kind: string; id: string; version: number } }>;
  };
  const reference = catalog.items.find(
    (item) => item.reference.kind === "built_in" && item.reference.id === themeID,
  )?.reference;
  if (!reference) {
    throw new Error(`built-in theme ${JSON.stringify(themeID)} is not available`);
  }

  const assignment = await request.put(`/api/v1/theme-assignments/${workspaceID}`, {
    headers,
    data: { reference },
  });
  if (!assignment.ok()) {
    throw new Error(
      `theme assignment failed with ${assignment.status()}: ${await assignment.text()}`,
    );
  }
}

type PublicationOptions = {
  contentProfile?: string;
  mediaIDs?: string[];
} & Partial<
  Pick<
    components["schemas"]["CreatePublicationBody"],
    "title" | "segments" | "renditions" | "social_account_ids" | "intent" | "creation_preset"
  >
>;

export async function createPublication(
  request: APIRequestContext,
  token: string,
  workspaceID: string,
  sourceText: string,
  { contentProfile = "short_text", mediaIDs = [], ...fields }: PublicationOptions = {},
) {
  const publication = await request.post("/api/v1/publications", {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      workspace_id: workspaceID,
      title: sourceText.slice(0, 80) || "Untitled",
      content_profile: contentProfile,
      source_text: sourceText,
      social_account_ids: [],
      media: mediaIDs.map((mediaID) => ({ media_id: mediaID })),
      ...fields,
    },
  });
  if (!publication.ok()) {
    throw new Error(
      `publication creation failed with ${publication.status()}: ${await publication.text()}`,
    );
  }
  return publication.json() as Promise<{
    id: string;
    publication_id?: string;
    revision: number;
  }>;
}

export async function authenticatePage(page: Page, token: string) {
  await page.context().addCookies([
    {
      name: "openpost_session",
      value: token,
      domain: "127.0.0.1",
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  // Most suites exercise the composer at `/`. Posts entry has its own coverage.
  await page.addInitScript(() => localStorage.setItem("openpost-landing", "compose"));
}

/** The composer destination row is a labelled region of destination tabs. */
export function composerDestinations(page: Page) {
  return page.getByRole("region", { name: "Destinations", exact: true });
}

export async function clickComposerDeliveryAction(page: Page, name: string) {
  const trigger = page.getByTestId("composer-delivery-menu");
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute("aria-expanded")) !== "true") {
    await trigger.click();
  }
  await expect(trigger).toHaveAttribute("aria-expanded", "true");
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  const action = menu.getByRole("menuitem", { name, exact: true });
  await expect(action).toBeVisible();
  await action.click();
}

export async function openComposerPlatformSettings(page: Page): Promise<void> {
  const toolbar = page.getByTestId("composer-variant-toolbar");
  // With nothing else to offer, the toolbar shows Platform settings as a plain button.
  const menu = toolbar.getByRole("button", { name: "Variant options", exact: true });
  if (await menu.isVisible()) {
    await menu.click();
    await page.getByRole("menuitem", { name: "Platform settings", exact: true }).click();
  } else {
    await toolbar.getByRole("button", { name: "Platform settings", exact: true }).click();
  }
}

/** The open design's or project's name: the first menu of the editor menubar. */
export function editorDocumentMenu(page: Page): Locator {
  return page.getByRole("banner").locator("[data-document-menu]");
}

/** Renames the open design or project the way a person does: double-click its name, type, Enter. */
export async function renameDocument(page: Page, name: string): Promise<void> {
  await editorDocumentMenu(page).dblclick();
  const field = page.getByRole("banner").getByRole("textbox");
  await field.fill(name);
  await field.press("Enter");
  await expect(editorDocumentMenu(page)).toContainText(name);
}

/** Registers `email` and adds them to the workspace with `role` through an accepted invitation. */
export async function addWorkspaceMember(
  request: APIRequestContext,
  ownerToken: string,
  workspaceID: string,
  email: string,
  role: "admin" | "editor" | "approver" | "viewer",
) {
  const member = await registerUser(request, email);
  const invitation = await request.post(`/api/v1/workspaces/${workspaceID}/invitations`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
    data: { email, role },
  });
  if (!invitation.ok()) {
    throw new Error(`invitation failed with ${invitation.status()}: ${await invitation.text()}`);
  }
  const token = new URL((await invitation.json()).accept_url).searchParams.get("token");
  const accepted = await request.post("/api/v1/workspace-invitations/accept", {
    headers: { Authorization: `Bearer ${member.token}` },
    data: { token },
  });
  if (!accepted.ok()) {
    throw new Error(`invitation accept failed with ${accepted.status()}: ${await accepted.text()}`);
  }
  const team = await request.get(`/api/v1/workspaces/${workspaceID}/team`, {
    headers: { Authorization: `Bearer ${ownerToken}` },
  });
  const members = ((await team.json()).members ?? []) as Array<{ user_id: string; email: string }>;
  const userID = members.find((item) => item.email === email)?.user_id;
  if (!userID) throw new Error(`${email} is not on the workspace team`);
  return { token: member.token, userID };
}
