import type { ReactNode, Ref } from "react";
import { View, type TextInput } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, TextField, type TextFieldProps } from "@/components/ui";
import { useNativeTheme } from "@/theme";

/** One line to write in with its send button, pinned under a chat or a comment. */
export function InboxComposer({
  action,
  children,
  inputRef,
  ...field
}: Omit<TextFieldProps, "children" | "style"> & {
  action: {
    label: string;
    accessibilityLabel?: string;
    disabled?: boolean;
    loading?: boolean;
    intent?: "focal" | "ordinary";
    onPress: () => void;
  } | null;
  /** Notes above the field. */
  children?: ReactNode;
  inputRef?: Ref<TextInput>;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const insets = useSafeAreaInsets();
  return (
    <View
      style={{
        borderTopColor: colors.outlineVariant,
        borderTopWidth: 1,
        gap: spacing.small,
        paddingBottom: Math.max(insets.bottom, spacing.medium),
        paddingHorizontal: spacing.large,
        paddingTop: spacing.small,
      }}
    >
      {children}
      {action ? (
        <View style={{ alignItems: "flex-end", flexDirection: "row", gap: spacing.small }}>
          <TextField
            {...field}
            ref={inputRef}
            multiline
            style={{ flex: 1, maxHeight: 144, minHeight: 48, paddingVertical: 12 }}
          />
          <Button
            title={action.label}
            accessibilityLabel={action.accessibilityLabel}
            intent={action.intent ?? "focal"}
            disabled={action.disabled}
            loading={action.loading}
            onPress={action.onPress}
            style={{ paddingHorizontal: spacing.medium }}
          />
        </View>
      ) : null}
    </View>
  );
}
