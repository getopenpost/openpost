import { View } from "react-native";

import { PressableSurface } from "@/components/pressable-row";
import { RoleIcon, type IconRole } from "@/components/role-icon";
import { NATIVE_CONTROL_METRICS, useNativeTheme } from "@/theme";

/** A page's own action beside its title, and the close and preview buttons over a full screen. */
export function RoundButton({
  active = false,
  disabled = false,
  icon,
  label,
  onPress,
}: {
  /** The action is changing what the page shows, such as a filter that is on. */
  active?: boolean;
  disabled?: boolean;
  icon: IconRole;
  label: string;
  onPress: () => void;
}) {
  const { colors, components, shape } = useNativeTheme().manifest;
  const size = NATIVE_CONTROL_METRICS.iconButtonSize;
  return (
    <PressableSurface
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: active }}
      disabled={disabled}
      hitSlop={4}
      onPress={onPress}
      pressedColor={colors.surfaceContainer}
      style={{
        alignItems: "center",
        backgroundColor: active ? colors.primaryContainer : colors.surface,
        borderColor: colors.outline,
        borderRadius: shape.full,
        borderWidth: components.card === "flat" || components.card === "lifted" ? 0 : 1,
        height: size,
        opacity: disabled ? 0.5 : 1,
        width: size,
      }}
    >
      <View>
        <RoleIcon
          role={icon}
          size={20}
          tintColor={active ? colors.onPrimaryContainer : colors.onSurface}
        />
      </View>
    </PressableSurface>
  );
}
