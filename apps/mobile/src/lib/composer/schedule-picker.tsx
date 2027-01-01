import DateTimePicker from "@react-native-community/datetimepicker";
import { useState } from "react";
import { Platform, View } from "react-native";

import { Button } from "@/components/ui";
import { applyPickerValue, firstPickerStep, type PickerStep } from "@/lib/date-time-picker";
import { formatDateTime } from "@/lib/format";
import { useNativeTheme } from "@/theme";

/** iOS shows the calendar and time in place. Android asks for them in its own dialogs. */
export function SchedulePicker({
  value,
  onChange,
}: {
  value: Date;
  onChange: (value: Date) => void;
}) {
  const theme = useNativeTheme();
  const [earliest] = useState(() => new Date());
  const [step, setStep] = useState<PickerStep | null>(null);
  if (Platform.OS === "ios") {
    return (
      <View style={{ alignItems: "center" }}>
        <DateTimePicker
          value={value}
          mode="datetime"
          display="inline"
          minimumDate={earliest}
          accentColor={theme.manifest.colors.primary}
          themeVariant={theme.manifest.scheme}
          onValueChange={(_, date) => onChange(date)}
        />
      </View>
    );
  }
  return (
    <>
      <Button
        title={formatDateTime(value.toISOString())}
        icon="calendar"
        intent="ordinary"
        accessibilityHint="Choose the date, then the time"
        onPress={() => setStep(firstPickerStep("android"))}
      />
      {step ? (
        <DateTimePicker
          key={step}
          value={value}
          mode={step}
          minimumDate={step === "date" ? earliest : undefined}
          onDismiss={() => setStep(null)}
          onValueChange={(_, date) => {
            const result = applyPickerValue(value, date, step);
            onChange(result.value);
            setStep(result.nextStep);
          }}
        />
      ) : null}
    </>
  );
}

export function nextHour(): Date {
  const date = new Date();
  date.setHours(date.getHours() + 1, 0, 0, 0);
  return date;
}

export function isPast(date: Date): boolean {
  return date.getTime() <= Date.now();
}
