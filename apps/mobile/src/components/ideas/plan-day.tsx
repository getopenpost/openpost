import DateTimePicker from "@react-native-community/datetimepicker";
import { Platform, View } from "react-native";

import { BottomDrawer } from "@/components/bottom-drawer";
import { BodyText, Button } from "@/components/ui";
import { dayFromKey, dayKey } from "@/lib/format";
import { useNativeTheme } from "@/theme";

/** A day to come back to an idea. It never schedules anything. */
export function PlanDay({
  day,
  onChange,
  onDismiss,
  open,
}: {
  day: string;
  onChange: (day: string) => void;
  onDismiss: () => void;
  open: boolean;
}) {
  const { spacing } = useNativeTheme().manifest;
  const value = day ? dayFromKey(day) : new Date();
  const clear = () => {
    onChange("");
    onDismiss();
  };
  if (Platform.OS !== "ios") {
    return open ? (
      <DateTimePicker
        mode="date"
        value={value}
        neutralButton={day ? { label: "Clear" } : undefined}
        onChange={(event, date) => {
          if (event.type === "neutralButtonPressed") return clear();
          onDismiss();
          if (event.type === "set" && date) onChange(dayKey(date));
        }}
      />
    ) : null;
  }
  return (
    <BottomDrawer compact open={open} title="Day" onDismiss={onDismiss}>
      <BodyText>A reminder for you. Nothing is scheduled.</BodyText>
      <DateTimePicker
        mode="date"
        display="spinner"
        value={value}
        onChange={(event, date) => {
          if (event.type === "set" && date) onChange(dayKey(date));
        }}
      />
      <View style={{ gap: spacing.small }}>
        <Button
          title={day ? "Done" : "Today"}
          intent="focal"
          onPress={() => {
            if (!day) onChange(dayKey(new Date()));
            onDismiss();
          }}
        />
        {day ? <Button title="Clear day" intent="quiet" onPress={clear} /> : null}
      </View>
    </BottomDrawer>
  );
}
