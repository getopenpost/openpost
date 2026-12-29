import * as WebBrowser from "expo-web-browser";
import { BodyText, Button } from "../ui";
import { getServer } from "@/lib/server";
import { View } from "react-native";
import { usePendingAction } from "@/lib/use-pending-action";
import { useState } from "react";

export function XMessagingRecovery({
  accountId,
  workspaceId,
}: {
  accountId: string;
  workspaceId: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = usePendingAction();
  async function openSettings() {
    setError(null);
    const server = getServer();
    if (!server) {
      setError("Select a server first.");
      return;
    }
    const url = new URL("/settings", server.baseUrl);
    url.searchParams.set("tab", "accounts");
    url.searchParams.set("account_id", accountId);
    url.searchParams.set("workspace_id", workspaceId);
    try {
      await WebBrowser.openBrowserAsync(url.toString());
    } catch {
      setError("Could not open account settings. Try again.");
    }
  }
  return (
    <View style={{ gap: 8 }}>
      <BodyText>
        X messaging uses its own authorization and account limits. Manage messaging access in
        account settings.
      </BodyText>
      <Button
        title="Manage X messaging"
        intent="ordinary"
        loading={pending}
        accessibilityRole="link"
        onPress={() => void run(openSettings)}
      />
      {error ? <BodyText accessibilityRole="alert">{error}</BodyText> : null}
    </View>
  );
}
