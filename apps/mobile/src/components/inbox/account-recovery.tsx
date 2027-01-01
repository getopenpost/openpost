import * as WebBrowser from "expo-web-browser";
import { View } from "react-native";
import { useState } from "react";
import { BodyText, Button } from "@/components/ui";
import { getServer } from "@/lib/server";
import { usePendingAction } from "@/lib/use-pending-action";
import { useNativeTheme } from "@/theme";

/** Names an account that needs attention and opens its settings, where it can be fixed. */
export function AccountNotice({
  accountId,
  workspaceId,
  title,
  message,
  action = "Settings",
}: {
  accountId: string;
  workspaceId: string;
  title?: string;
  message: string;
  action?: string;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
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
    <View style={{ gap: spacing.extraSmall }}>
      <View
        style={{
          alignItems: "center",
          columnGap: spacing.small,
          flexDirection: "row",
          flexWrap: "wrap",
        }}
      >
        <View style={{ flexBasis: 180, flexGrow: 1, flexShrink: 1 }}>
          {title ? (
            <BodyText numberOfLines={2} style={{ color: colors.onSurface }}>
              {title}
            </BodyText>
          ) : null}
          <BodyText numberOfLines={2}>{message}</BodyText>
        </View>
        <Button
          title={action}
          accessibilityLabel={`${action}, open account settings`}
          accessibilityHint="Opens in the browser"
          accessibilityRole="link"
          intent="ordinary"
          loading={pending}
          onPress={() => void run(openSettings)}
        />
      </View>
      {error ? <BodyText accessibilityRole="alert">{error}</BodyText> : null}
    </View>
  );
}

export function XMessagingRecovery(props: { accountId: string; workspaceId: string }) {
  return (
    <AccountNotice
      {...props}
      message="X messages need their own permission and have account limits."
    />
  );
}
