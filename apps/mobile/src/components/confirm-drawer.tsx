import { useState } from "react";
import { View } from "react-native";

import { BottomDrawer } from "@/components/bottom-drawer";
import { BodyText, Button } from "@/components/ui";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { useNativeTheme } from "@/theme";

/**
 * Asks one question before a consequential action. `onConfirm` may return a
 * promise: the sheet stays open until it settles, closes on success, and shows
 * `errorMessage` with the action still available when it rejects.
 */
export function ConfirmDrawer({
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
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  function dismiss() {
    setFailed(false);
    onDismiss();
  }

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await onConfirm();
    } catch {
      setFailed(true);
      void errorHaptic();
      return;
    } finally {
      setBusy(false);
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
        <Button
          title={confirmLabel}
          intent={intent}
          loading={busy}
          onPress={() => void confirm()}
        />
        <Button title={cancelLabel} intent="quiet" disabled={busy} onPress={dismiss} />
      </View>
    </BottomDrawer>
  );
}
