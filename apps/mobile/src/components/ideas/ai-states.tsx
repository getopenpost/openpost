import { ActivityIndicator, View } from "react-native";

import { IconTile } from "@/components/icon-tile";
import { BodyText, Button, Card, ContentTitle } from "@/components/ui";
import { useNativeTheme } from "@/theme";

/** What AI is doing right now, with the way to stop it. */
export function AIWaiting({
  busy,
  onCancel,
  progress,
}: {
  busy: boolean;
  onCancel: () => void;
  progress: string;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  return (
    <Card style={{ alignItems: "center", flexDirection: "row", gap: spacing.medium }}>
      <ActivityIndicator color={colors.primary} />
      <BodyText accessibilityLiveRegion="polite" style={{ color: colors.onSurface, flex: 1 }}>
        {progress}
      </BodyText>
      <Button title="Stop" intent="ordinary" disabled={busy} onPress={onCancel} />
    </Card>
  );
}

/** Why there are no posts. The idea below it is untouched. */
export function AIProblem({
  action,
  detail,
  title,
}: {
  action?: { busy: boolean; label: string; onPress: () => void };
  detail: string;
  title: string;
}) {
  const { spacing } = useNativeTheme().manifest;
  return (
    <Card style={{ gap: spacing.medium }}>
      <View style={{ flexDirection: "row", gap: spacing.medium }}>
        <IconTile icon={action ? "warning" : "sparkles"} tone={action ? "danger" : "neutral"} />
        <View accessibilityRole="alert" style={{ flex: 1, gap: 2 }}>
          <ContentTitle>{title}</ContentTitle>
          <BodyText>{detail}</BodyText>
        </View>
      </View>
      {action ? (
        <Button
          title={action.label}
          intent="ordinary"
          loading={action.busy}
          onPress={action.onPress}
        />
      ) : null}
    </Card>
  );
}
