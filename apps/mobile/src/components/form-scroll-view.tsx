import { KeyboardAwareScrollView } from "react-native-keyboard-controller";

/** Keep the focused field above the keyboard and let the first tap activate controls. */
export function FormScrollView(props: React.ComponentProps<typeof KeyboardAwareScrollView>) {
  return (
    <KeyboardAwareScrollView
      bottomOffset={18}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
      {...props}
    />
  );
}
