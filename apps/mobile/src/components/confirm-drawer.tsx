import { useState } from "react";
import { View } from "react-native";

import { BottomDrawer } from "@/components/bottom-drawer";
import { BodyText, Button } from "@/components/ui";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { usePendingAction } from "@/lib/use-pending-action";
import { useNativeTheme } from "@/theme";

/**
 * Asks one question before a consequential action. `onConfirm` may return a
 * promise: the sheet stays open until it settles, closes on success, and shows
 * `errorMessage` with the action still available when it rejects.
 */
export function ConfirmDrawer({
  alternative,
  body,
  cancelLabel = "Cancel",
  confirmLabel,
  errorMessage = "That did not work. Try again.",
  intent = "destructive",
  onConfirm,
  onDismiss,
  open,
  title,
}: {
  /** A safer way out, offered above the confirmation. */
  alternative?: { label: string; disabled?: boolean; onPress: () => void };
  body?: string;
  cancelLabel?: string;
  confirmLabel: string;
  errorMessage?: string;
  intent?: "destructive" | "focal";
  onConfirm: () => void | Promise<void>;
  onDismiss: () => void;
  open: boolean;
  title: string;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const { pending: busy, run } = usePendingAction();
  const [failed, setFailed] = useState(false);

  function dismiss() {
    setFailed(false);
    onDismiss();
  }

  async function confirm() {
    setFailed(false);
    try {
      await onConfirm();
    } catch {
      setFailed(true);
      void errorHaptic();
      return;
    }
    void successHaptic();
    onDismiss();
  }

  return (
    <BottomDrawer
      closeButton={false}
      compact
      dismissible={!busy}
      onDismiss={dismiss}
      open={open}
      title={title}
    >
      {body ? <BodyText>{body}</BodyText> : null}
      {failed ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
          {errorMessage}
        </BodyText>
      ) : null}
      <View style={{ gap: spacing.small }}>
        {alternative ? (
          <Button
            title={alternative.label}
            intent="focal"
            disabled={busy || alternative.disabled}
            onPress={() => {
              dismiss();
              alternative.onPress();
            }}
          />
        ) : null}
        <Button
          title={confirmLabel}
          intent={intent}
          loading={busy}
          onPress={() => void run(confirm)}
        />
        <Button title={cancelLabel} intent="quiet" disabled={busy} onPress={dismiss} />
      </View>
    </BottomDrawer>
  );
}
