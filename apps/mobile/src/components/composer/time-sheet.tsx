import { useState } from "react";

import { BottomDrawer } from "@/components/bottom-drawer";
import { RadioRow, RowGroup } from "@/components/pressable-row";
import { BodyText, Button } from "@/components/ui";
import { isPast, nextHour, SchedulePicker } from "@/lib/composer/schedule-picker";
import { useNativeTheme } from "@/theme";

/** When the post goes out. Choosing only sets the time; the button in the dock acts on it. */
export function TimeSheet({
  error,
  loadingSlot,
  now,
  onDismiss,
  onNextSlot,
  onNow,
  onTime,
  scheduledAt,
  timeRequired,
}: {
  error: string | null;
  loadingSlot: boolean;
  now: boolean;
  onDismiss: () => void;
  onNextSlot: () => void;
  onNow: () => void;
  onTime: (time: Date | null) => void;
  scheduledAt: Date | null;
  /** A post already in the queue keeps a time. */
  timeRequired: boolean;
}) {
  const { colors } = useNativeTheme().manifest;
  const [suggested] = useState(nextHour);
  const shown = scheduledAt ?? suggested;
  return (
    <BottomDrawer compact open title="When" onDismiss={onDismiss}>
      <RowGroup accessibilityRole="radiogroup" accessibilityLabel="When">
        <RadioRow title="Now" selected={now} onPress={onNow} />
        <RadioRow
          title="Next open slot"
          busy={loadingSlot}
          selected={false}
          disabled={loadingSlot}
          onPress={onNextSlot}
        />
        {timeRequired ? null : (
          <RadioRow title="No time" selected={!now && !scheduledAt} onPress={() => onTime(null)} />
        )}
      </RowGroup>
      <SchedulePicker value={shown} onChange={onTime} />
      {error || (!now && scheduledAt && isPast(scheduledAt)) ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
          {error ?? "That time has passed."}
        </BodyText>
      ) : null}
      <Button title="Done" intent="focal" onPress={onDismiss} />
    </BottomDrawer>
  );
}
