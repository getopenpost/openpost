import { useState } from "react";
import { View } from "react-native";

import { BodyText, Button, Card, TextField } from "@/components/ui";
import { useNativeTheme } from "@/theme";

/** The thought goes straight in. Everything else about it can wait until it is opened. */
export function IdeaCapture({
  autoFocus,
  error,
  onChangeText,
  onSave,
  saving,
  text,
}: {
  autoFocus: boolean;
  error: string;
  onChangeText: (text: string) => void;
  onSave: () => void;
  saving: boolean;
  text: string;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const [focus] = useState(autoFocus);
  return (
    <Card style={{ gap: spacing.small, padding: 15 }}>
      <TextField
        accessibilityLabel="New idea"
        autoFocus={focus}
        multiline
        onChangeText={onChangeText}
        placeholder="Write down a thought"
        style={[
          typography.bodyLarge,
          {
            backgroundColor: "transparent",
            borderBottomWidth: 0,
            borderWidth: 0,
            fontSize: 18,
            lineHeight: 25,
            minHeight: 76,
            paddingHorizontal: 0,
            paddingTop: 0,
          },
        ]}
        textAlignVertical="top"
        value={text}
      />
      {error ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
          {error}
        </BodyText>
      ) : null}
      <View style={{ alignItems: "flex-end" }}>
        <Button
          title="Save"
          intent="focal"
          disabled={!text.trim()}
          loading={saving}
          onPress={onSave}
          style={{ minWidth: 104 }}
        />
      </View>
    </Card>
  );
}
