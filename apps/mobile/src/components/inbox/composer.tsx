import type { ReactNode, Ref } from "react";
import type { TextInput } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ReplyBar, ReplyField, type ReplyAction } from "@/components/inbox/reply-field";
import type { TextFieldProps } from "@/components/ui";
import { useNativeTheme } from "@/theme";

/** The bar to write in, pinned under a chat or a comment. */
export function InboxComposer({
  action,
  children,
  inputRef,
  ...field
}: Omit<TextFieldProps, "children" | "style" | "multiline"> & {
  action: ReplyAction | null;
  /** Notes above the field. */
  children?: ReactNode;
  inputRef?: Ref<TextInput>;
}) {
  const { spacing } = useNativeTheme().manifest;
  const insets = useSafeAreaInsets();
  return (
    <ReplyBar paddingBottom={Math.max(insets.bottom, spacing.medium)}>
      {children}
      {action ? <ReplyField {...field} action={action} inputRef={inputRef} /> : null}
    </ReplyBar>
  );
}
