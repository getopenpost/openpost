import { Switch, View } from "react-native";

import { NativeText } from "@/components/native-text";
import { NATIVE_CONTROL_METRICS, useNativeTheme } from "@/theme";

/** One setting that is on or off, as a row in a `RowGroup`. */
export function SwitchRow({
  accessibilityLabel,
  disabled,
  onChange,
  title,
  value,
}: {
  accessibilityLabel?: string;
  disabled?: boolean;
  onChange: (value: boolean) => void;
  title: string;
  value: boolean;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  return (
    <View
      style={{
        alignItems: "center",
        flexDirection: "row",
        gap: spacing.medium,
        minHeight: NATIVE_CONTROL_METRICS.textFieldMinHeight,
        paddingHorizontal: spacing.medium,
        paddingVertical: spacing.small,
      }}
    >
      <NativeText style={[typography.bodyLarge, { color: colors.onSurface, flex: 1 }]}>
        {title}
      </NativeText>
      <Switch
        accessibilityLabel={accessibilityLabel ?? title}
        disabled={disabled}
        hitSlop={8}
        onValueChange={onChange}
        trackColor={{ true: colors.primary }}
        value={value}
      />
    </View>
  );
}
