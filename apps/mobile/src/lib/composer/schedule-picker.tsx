import DateTimePicker from "@react-native-community/datetimepicker";
import { useState } from "react";
import { Platform, View } from "react-native";

import { Segments } from "@/components/segments";
import { Button } from "@/components/ui";
import { applyPickerValue, firstPickerStep, type PickerStep } from "@/lib/date-time-picker";
import { dayTitle, formatDateTime, formatTime } from "@/lib/format";
import { useNativeTheme } from "@/theme";

// Both pickers take the same room, so the buttons below them stay put.
const PICKER_HEIGHT = 330;

/** iOS shows the calendar or a time wheel in place. Android asks for them in its own dialogs. */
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
  const [choosing, setChoosing] = useState<"date" | "time">("date");
  if (Platform.OS === "ios") {
    return (
      <View style={{ gap: theme.manifest.spacing.small }}>
        <Segments
          values={[
            { value: "date", label: dayTitle(value) },
            { value: "time", label: formatTime(value.toISOString()) },
          ]}
          selected={choosing}
          onSelect={setChoosing}
        />
        {/* The calendar's own time field opens nothing inside a sheet, so the time has a wheel. */}
        <View style={{ alignItems: "center", justifyContent: "center", minHeight: PICKER_HEIGHT }}>
          <DateTimePicker
            key={choosing}
            value={value}
            mode={choosing}
            display={choosing === "date" ? "inline" : "spinner"}
            minimumDate={choosing === "date" ? earliest : undefined}
            accentColor={theme.manifest.colors.primary}
            themeVariant={theme.manifest.scheme}
            onValueChange={(_, date) => onChange(date)}
          />
        </View>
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
