import { useEffect } from "react";
import { View } from "react-native";
import { BodyText, Button } from "@/components/ui";
import { useNativeTheme } from "@/theme";

const VISIBLE_MS = 8000;

/** Floats over the list, so archiving from the middle of it still offers the way back. */
export function UndoBar({
  message,
  disabled,
  onUndo,
  onExpire,
}: {
  message: string;
  disabled: boolean;
  onUndo: () => void;
  onExpire: () => void;
}) {
  const { colors, shape, spacing } = useNativeTheme().manifest;
  useEffect(() => {
    const timer = setTimeout(onExpire, VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [onExpire, message]);
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        alignItems: "center",
        backgroundColor: colors.surfaceContainerHigh,
        borderRadius: shape.medium,
        flexDirection: "row",
        gap: spacing.small,
        paddingStart: spacing.medium,
      }}
    >
      <BodyText style={{ color: colors.onSurface, flex: 1 }}>{message}</BodyText>
      <Button title="Undo" intent="quiet" disabled={disabled} onPress={onUndo} />
    </View>
  );
}
