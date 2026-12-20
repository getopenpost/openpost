import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { execute } from "../app/database";
import { authenticatePage, createWorkspace, registerUser } from "../app/helpers";

export type RecordScene = (page: Page, action: () => Promise<void>) => Promise<void>;

export async function studio(page: Page, request: APIRequestContext, email: string) {
  const { token } = await registerUser(request, email);
  const workspace = await createWorkspace(request, token, "Acorn Studio");
  await authenticatePage(page, token);
  return { token, workspaceId: workspace.id };
}

export function studioAccount(workspaceId: string, platform: "x" | "bluesky") {
  const account = randomUUID();
  const connection = randomUUID();
  const accountId = platform === "x" ? account : "did:plc:acorn";
  const username = platform === "x" ? "acornprints" : "acornprints.bsky.social";
  // These destinations resolve from the stored binding without a live provider lookup.
  execute(`
    INSERT INTO publishing_connections (id, workspace_id, backend, backend_user_id, backend_workspace_id,
                                        profile_id, enabled_platforms, credential_encrypted)
      VALUES ('${connection}', '${workspaceId}', 'zernio', 'acorn', '${workspaceId}',
              '${workspaceId}', ARRAY['${platform}'], '\\x00');
    INSERT INTO social_accounts (id, workspace_id, slug, platform, account_id, account_username,
                                 access_token_encrypted, is_active, publishing_connection_id, publishing_backend,
                                 backend_account_id, backend_profile_id, capability_checked_at)
      VALUES ('${account}', '${workspaceId}', 'acorn', '${platform}', '${accountId}', '${username}',
              '', true, '${connection}', 'zernio', '${account}', '${workspaceId}', CURRENT_TIMESTAMP);
  `);
  return account;
}
