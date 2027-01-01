import * as WebBrowser from "expo-web-browser";
import { getServer } from "./server";

/** Accounts connect and reconnect on the web. Resolves once the browser is closed again on iOS. */
export async function openAccountSettings(accountId: string, workspaceId: string) {
  const server = getServer();
  if (!server) throw new Error("No server selected");
  const url = new URL("/settings", server.baseUrl);
  url.searchParams.set("tab", "accounts");
  url.searchParams.set("account_id", accountId);
  url.searchParams.set("workspace_id", workspaceId);
  await WebBrowser.openBrowserAsync(url.toString());
}
