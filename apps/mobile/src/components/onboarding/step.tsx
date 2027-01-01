import type { ReactNode } from "react";
import { useWindowDimensions, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Brand } from "@/components/brand";
import { DitherFill } from "@/components/dither-fill";
import { BodyText, PageTitle, Screen } from "@/components/ui";
import { useNativeTheme } from "@/theme";

const BRAND_BAND = 170;
/** A field, an error line and the button under it, so the keyboard covers none of them. */
const ROOM_UNDER_FIELD = 130;
const MAX_ROOM_SCALE = 1.5;

/** One step on the way in: the brand, one sentence, one thing to do, and quiet ways out below. */
export function OnboardingStep({
  children,
  corner,
  detail,
  footer,
  title,
}: {
  children?: ReactNode;
  /** A round button across from the brand. */
  corner?: ReactNode;
  detail?: string;
  /** Rare actions, at the foot of the screen. */
  footer?: ReactNode;
  title: string;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  return (
    <Screen safeTop={false}>
      <View
        pointerEvents="none"
        style={{
          end: 0,
          height: insets.top + BRAND_BAND,
          position: "absolute",
          start: 0,
          top: 0,
        }}
      >
        <DitherFill color={colors.primary} direction="up" flatOpacity={0} opacity={0.45} />
      </View>
      <KeyboardAwareScrollView
        bottomOffset={ROOM_UNDER_FIELD * Math.min(fontScale, MAX_ROOM_SCALE)}
        contentContainerStyle={{
          flexGrow: 1,
          paddingBottom: insets.bottom + spacing.large,
          paddingHorizontal: spacing.large + 4,
          paddingTop: 36,
        }}
        keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        // Starts under the clock, so the brand never scrolls across it.
        style={{ marginTop: insets.top }}
      >
        <View style={{ alignItems: "center", flexDirection: "row", gap: spacing.medium }}>
          <Brand style={{ flex: 1 }} />
          {corner}
        </View>
        <View style={{ gap: spacing.small, marginBottom: 28, marginTop: 64 }}>
          <PageTitle>{title}</PageTitle>
          {detail ? <BodyText style={{ fontSize: 16, lineHeight: 23 }}>{detail}</BodyText> : null}
        </View>
        <View style={{ gap: spacing.medium }}>{children}</View>
        <View style={{ flexGrow: 1, minHeight: 40 }} />
        {footer}
      </KeyboardAwareScrollView>
    </Screen>
  );
}
