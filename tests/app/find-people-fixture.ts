import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import { authenticatePage, createWorkspace, registerUser } from "./helpers";
import { execute } from "./database";

export async function openDisabledGrow(page: Page, request: APIRequestContext) {
  const { token } = await registerUser(request, `grow-${randomUUID()}@studio.example`);
  const workspace = await createWorkspace(request, token, "Garden");
  const account = randomUUID();
  const grant = randomUUID();
  execute(`
    INSERT INTO oauth_grants(id,workspace_id,provider,access_token_encrypted,validated_at)
      VALUES('${grant}','${workspace.id}','bluesky','\\x00',CURRENT_TIMESTAMP);
    INSERT INTO social_accounts(id,workspace_id,slug,platform,account_id,account_username,access_token_encrypted,is_active,oauth_grant_id)
      VALUES('${account}','${workspace.id}','garden','bluesky','did:plc:garden','garden.bsky.social','\\x00',true,'${grant}');
    INSERT INTO account_features(social_account_id,workspace_id,feature,enabled,decided_at)
      VALUES('${account}','${workspace.id}','grow',false,CURRENT_TIMESTAMP);
  `);
  await authenticatePage(page, token);
  await page.goto("/grow");
}
