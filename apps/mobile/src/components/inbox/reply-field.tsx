import type { ReactNode, Ref } from "react";
import { StyleSheet, View, type TextInput } from "react-native";
import type { IconRole } from "@/components/role-icon";
import { Button, TextField, type TextFieldProps } from "@/components/ui";
import { buttonRadius, NATIVE_CONTROL_METRICS, useNativeTheme } from "@/theme";

const INSET = 3;
/** A taller reply keeps calm corners on themes with round buttons. */
const MAX_RADIUS = 24;

export interface ReplyAction {
  /** The word on the button, or its spoken name when it has an icon. */
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  icon?: IconRole;
  intent?: "focal" | "ordinary";
  loading?: boolean;
  onPress: () => void;
}

/** Words and their send button in one box. It grows with the words. */
export function ReplyField({
  action,
  inputRef,
  ...field
}: Omit<TextFieldProps, "children" | "style" | "multiline"> & {
  action: ReplyAction;
  inputRef?: Ref<TextInput>;
}) {
  const { manifest } = useNativeTheme();
  const radius = Math.min(buttonRadius(manifest), MAX_RADIUS);
  const size = NATIVE_CONTROL_METRICS.buttonMinHeight;
  return (
    <View
      style={{
        alignItems: "flex-end",
        backgroundColor: manifest.colors.surfaceContainer,
        borderRadius: radius + INSET,
        flexDirection: "row",
        gap: manifest.spacing.extraSmall,
        padding: INSET,
      }}
    >
      <TextField
        selectionColor={manifest.colors.primary}
        {...field}
        ref={inputRef}
        multiline
        // Optically centred: the words sit low in their own line.
        style={[styles.input, { minHeight: size, paddingBottom: 14, paddingTop: 11 }]}
      />
      <Button
        title={action.label}
        accessibilityLabel={action.accessibilityLabel}
        icon={action.icon}
        display={action.icon ? "icon" : "label"}
        intent={action.intent ?? "focal"}
        disabled={action.disabled}
        loading={action.loading}
        onPress={action.onPress}
        style={
          action.icon
            ? { borderRadius: radius, paddingHorizontal: 0, width: size }
            : { borderRadius: radius, paddingHorizontal: manifest.spacing.medium }
        }
      />
    </View>
  );
}

/** Notes and the field, pinned under a chat or a comment. */
export function ReplyBar({
  children,
  paddingBottom,
}: {
  children: ReactNode;
  paddingBottom: number;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  return (
    <View
      style={{
        backgroundColor: colors.background,
        borderTopColor: colors.outline,
        borderTopWidth: StyleSheet.hairlineWidth,
        gap: spacing.small,
        paddingBottom,
        paddingHorizontal: spacing.large,
        paddingTop: spacing.small,
      }}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  input: {
    backgroundColor: "transparent",
    borderBottomWidth: 0,
    borderWidth: 0,
    flex: 1,
    maxHeight: 144,
  },
});
