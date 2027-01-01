import { useWindowDimensions, View } from "react-native";
import { useState } from "react";
import { BodyText, Button } from "@/components/ui";
import { openAccountSettings } from "@/lib/account-settings";
import { usePendingAction } from "@/lib/use-pending-action";
import { appearanceLayoutPresentation, useNativeTheme } from "@/theme";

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
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const [error, setError] = useState<string | null>(null);
  const { pending, run } = usePendingAction();
  async function openSettings() {
    setError(null);
    try {
      await openAccountSettings(accountId, workspaceId);
    } catch {
      setError("Could not open account settings. Try again.");
    }
  }
  return (
    <View style={{ gap: spacing.extraSmall }}>
      <View
        style={{
          alignItems: stacked ? "stretch" : "center",
          flexDirection: stacked ? "column" : "row",
          flexWrap: stacked ? "nowrap" : "wrap",
          gap: spacing.small,
        }}
      >
        <View style={stacked ? undefined : { flexBasis: 180, flexGrow: 1, flexShrink: 1 }}>
          {title ? (
            <BodyText numberOfLines={stacked ? undefined : 2} style={{ color: colors.onSurface }}>
              {title}
            </BodyText>
          ) : null}
          <BodyText numberOfLines={stacked ? undefined : 2}>{message}</BodyText>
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
