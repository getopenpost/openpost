import { Children, Fragment, isValidElement, type ReactNode } from "react";
import {
  StyleSheet,
  useWindowDimensions,
  View,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { DitherPressable } from "@/components/dither-pressable";
import { NativeText as Text } from "@/components/native-text";
import { RoleIcon, type IconRole } from "@/components/role-icon";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText, SectionHeader } from "@/components/ui";
import { useReduceMotion } from "@/components/use-reduce-motion";
import { pressHaptic, selectionHaptic } from "@/lib/haptics";
import { appearanceLayoutPresentation, NATIVE_CONTROL_METRICS, useNativeTheme } from "@/theme";

const PRESS_SCALE = 0.985;
const PRESS_TIMING = { duration: 160, easing: Easing.out(Easing.cubic) };

type RowHaptic = "press" | "selection" | "none";

/**
 * The quiet pressable behind every row: a small press scale, the theme's sunken
 * surface while held, a focus ring and a haptic when the press commits. Use it
 * directly when a row needs its own layout.
 */
export function PressableSurface({
  children,
  containerStyle,
  haptic = "press",
  onPress,
  onPressIn,
  onPressOut,
  style,
  ...props
}: Omit<PressableProps, "children" | "style"> & {
  children: ReactNode;
  /** Places the row in its parent, for example `flex: 1`. */
  containerStyle?: StyleProp<ViewStyle>;
  haptic?: RowHaptic;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, shape } = useNativeTheme().manifest;
  const reduceMotion = useReduceMotion();
  const scale = useSharedValue(1);
  const scaleStyle = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  function scaleTo(value: number) {
    scale.set(reduceMotion ? 1 : withTiming(value, PRESS_TIMING));
  }
  return (
    <Animated.View style={[containerStyle, scaleStyle]}>
      <DitherPressable
        accessibilityRole="button"
        {...props}
        radius={shape.medium}
        focusColor={colors.focus}
        onPressIn={(event) => {
          scaleTo(PRESS_SCALE);
          onPressIn?.(event);
        }}
        onPressOut={(event) => {
          scaleTo(1);
          onPressOut?.(event);
        }}
        onPress={(event) => {
          if (haptic === "press") void pressHaptic();
          else if (haptic === "selection") void selectionHaptic();
          onPress?.(event);
        }}
        style={({ pressed }) => [
          styles.surface,
          { borderRadius: shape.medium },
          pressed && { backgroundColor: colors.surfaceContainer },
          style,
        ]}
      >
        {children}
      </DitherPressable>
    </Animated.View>
  );
}

export type PressableRowProps = Omit<
  React.ComponentProps<typeof PressableSurface>,
  "children" | "onPress" | "style"
> & {
  /** Shows that the row opens another screen. */
  chevron?: boolean;
  detail?: string;
  icon?: IconRole;
  /** Replaces the icon, for example with an avatar. Keep it decorative. */
  leading?: ReactNode;
  onPress: () => void;
  title: string;
  tone?: "default" | "destructive" | "link";
  /** Replaces the chevron. Keep it decorative; the row announces its text only. */
  trailing?: ReactNode;
  value?: string;
};

/** One line in a list of places or actions. Group rows with `RowGroup`. */
export function PressableRow({
  accessibilityLabel,
  accessibilityState,
  chevron = false,
  detail,
  disabled,
  icon,
  leading,
  title,
  tone = "default",
  trailing,
  value,
  ...props
}: PressableRowProps) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const titleColor = disabled
    ? colors.onSurfaceVariant
    : tone === "destructive"
      ? colors.error
      : tone === "link"
        ? colors.link
        : colors.onSurface;
  const valueText = value ? (
    <BodyText style={stacked ? undefined : styles.value}>{value}</BodyText>
  ) : null;
  return (
    <PressableSurface
      {...props}
      accessibilityLabel={accessibilityLabel ?? [title, detail, value].filter(Boolean).join(", ")}
      accessibilityState={{ ...accessibilityState, disabled: Boolean(disabled) }}
      disabled={disabled}
      style={{
        alignItems: "center",
        flexDirection: "row",
        gap: spacing.medium,
        paddingHorizontal: spacing.medium,
        paddingVertical: spacing.small,
      }}
    >
      {leading ??
        (icon ? (
          <RoleIcon
            role={icon}
            size={22}
            tintColor={tone === "default" ? colors.onSurfaceVariant : titleColor}
          />
        ) : null)}
      <View style={styles.copy}>
        <Text style={[typography.bodyLarge, { color: titleColor }]}>{title}</Text>
        {detail ? <BodyText>{detail}</BodyText> : null}
        {stacked ? valueText : null}
      </View>
      {stacked ? null : valueText}
      {trailing ??
        (chevron ? (
          <ThemeIcon role="disclosure" size={18} tintColor={colors.onSurfaceVariant} />
        ) : null)}
    </PressableSurface>
  );
}

/** One choice in a `RowGroup` with `accessibilityRole="radiogroup"`. */
export function RadioRow({
  busy = false,
  selected,
  ...props
}: Omit<
  PressableRowProps,
  "accessibilityRole" | "accessibilityState" | "chevron" | "haptic" | "tone" | "trailing" | "value"
> & {
  /** The choice is being saved. */
  busy?: boolean;
  selected: boolean;
}) {
  return (
    <PressableRow
      {...props}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, busy }}
      haptic={selected ? "none" : "selection"}
      trailing={<RadioMark busy={busy} selected={selected} />}
    />
  );
}

function RadioMark({ busy, selected }: { busy: boolean; selected: boolean }) {
  const { colors, shape } = useNativeTheme().manifest;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.radio,
        {
          backgroundColor: selected ? colors.primary : "transparent",
          borderColor: selected || busy ? colors.primary : colors.onSurfaceVariant,
          borderRadius: shape.full,
        },
      ]}
    >
      {selected ? (
        <ThemeIcon role="check" size={16} tintColor={colors.onPrimary} />
      ) : busy ? (
        <View
          style={[styles.radioDot, { backgroundColor: colors.primary, borderRadius: shape.full }]}
        />
      ) : null}
    </View>
  );
}

/**
 * Rows directly on the canvas with a hairline between them. Their text lines up
 * with the heading while the pressed surface reaches past it, so give the group
 * at least `spacing.medium` of side padding.
 */
export function RowGroup({
  accessibilityLabel,
  accessibilityRole,
  children,
  title,
}: {
  accessibilityLabel?: string;
  accessibilityRole?: "radiogroup" | "list";
  children: ReactNode;
  title?: string;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  return (
    <View>
      {title ? <SectionHeader label={title} /> : null}
      <View
        accessibilityLabel={accessibilityLabel}
        accessibilityRole={accessibilityRole}
        style={{ marginHorizontal: spacing.extraSmall - spacing.medium }}
      >
        {Children.toArray(children).map((row, index) => (
          <Fragment key={isValidElement(row) ? row.key : index}>
            {index > 0 ? (
              <View
                style={{
                  backgroundColor: colors.outlineVariant,
                  height: StyleSheet.hairlineWidth,
                  marginHorizontal: spacing.medium,
                }}
              />
            ) : null}
            {row}
          </Fragment>
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  copy: {
    flex: 1,
    gap: 2,
    minWidth: 0,
  },
  radio: {
    alignItems: "center",
    borderWidth: 2,
    height: 26,
    justifyContent: "center",
    width: 26,
  },
  radioDot: {
    height: 10,
    width: 10,
  },
  surface: {
    justifyContent: "center",
    minHeight: NATIVE_CONTROL_METRICS.buttonMinHeight,
  },
  value: {
    flexShrink: 1,
    maxWidth: "45%",
    textAlign: "right",
  },
});
