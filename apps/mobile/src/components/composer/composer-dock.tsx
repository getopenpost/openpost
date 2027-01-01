import { StyleSheet, useWindowDimensions, View } from "react-native";

import { NativeText } from "@/components/native-text";
import { PressableSurface } from "@/components/pressable-row";
import { RoleIcon, type IconRole } from "@/components/role-icon";
import { BodyText, Button } from "@/components/ui";
import { appearanceLayoutPresentation, useNativeTheme } from "@/theme";

export type DockTool = {
  disabled?: boolean;
  icon: IconRole;
  label: string;
  onPress: () => void;
};

/** What can be added, when it goes out, and the one thing that happens next. */
export function ComposerDock({
  assist,
  bottomInset,
  message,
  onHeight,
  onTime,
  primary,
  time,
  tools,
}: {
  assist: { disabled: boolean; loading: boolean; onPress: () => void };
  bottomInset: number;
  message?: { text: string; alert: boolean };
  onHeight: (height: number) => void;
  onTime?: () => void;
  primary?: { disabled: boolean; label: string; loading: boolean; onPress: () => void };
  time: string;
  tools: readonly DockTool[];
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const assistColor = assist.disabled ? colors.onSurfaceVariant : colors.primary;
  return (
    <View
      onLayout={(event) => onHeight(event.nativeEvent.layout.height)}
      style={{
        backgroundColor: colors.background,
        borderTopColor: colors.outline,
        borderTopWidth: StyleSheet.hairlineWidth,
        gap: 6,
        paddingBottom: bottomInset + spacing.small,
        paddingHorizontal: spacing.large,
        paddingTop: 6,
      }}
    >
      {message ? (
        <BodyText
          accessibilityRole={message.alert ? "alert" : undefined}
          numberOfLines={4}
          style={message.alert ? { color: colors.error } : undefined}
        >
          {message.text}
        </BodyText>
      ) : null}
      <View style={[styles.tools, { marginStart: -11 }]}>
        {tools.map(({ disabled, icon, label, onPress }) => (
          <PressableSurface
            key={label}
            accessibilityLabel={label}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={onPress}
            style={[styles.tool, { opacity: disabled ? 0.4 : 1 }]}
          >
            <RoleIcon role={icon} size={23} tintColor={colors.onSurface} />
          </PressableSurface>
        ))}
        <PressableSurface
          accessibilityLabel="AI assist"
          accessibilityState={{ busy: assist.loading, disabled: assist.disabled }}
          containerStyle={{ flexShrink: 1, marginStart: "auto" }}
          disabled={assist.disabled || assist.loading}
          onPress={assist.onPress}
          style={styles.assist}
        >
          <RoleIcon role="sparkles" size={19} tintColor={assistColor} />
          <NativeText
            maxFontSizeMultiplier={1.4}
            numberOfLines={1}
            style={[typography.labelLarge, { color: assistColor, flexShrink: 1 }]}
          >
            {assist.loading ? "Writing" : "AI assist"}
          </NativeText>
        </PressableSurface>
      </View>
      {primary ? (
        <View style={{ flexDirection: stacked ? "column" : "row", gap: 10 }}>
          {onTime ? (
            <Button
              title={time}
              icon="clock"
              intent="ordinary"
              accessibilityLabel={`Time, ${time}`}
              onPress={onTime}
              style={[styles.button, { paddingHorizontal: spacing.medium }]}
            />
          ) : null}
          <Button
            title={primary.label}
            intent="focal"
            disabled={primary.disabled}
            loading={primary.loading}
            onPress={primary.onPress}
            style={[styles.button, stacked ? null : { flex: 1 }]}
          />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  assist: { alignItems: "center", flexDirection: "row", gap: 7, minHeight: 44 },
  button: { minHeight: 52 },
  tool: { alignItems: "center", height: 44, minHeight: 44, width: 44 },
  tools: { alignItems: "center", flexDirection: "row", gap: 2 },
});
