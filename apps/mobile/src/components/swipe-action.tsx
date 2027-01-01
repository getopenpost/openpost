import { useRef, type ReactNode } from "react";
import { I18nManager, useWindowDimensions, View } from "react-native";
import Swipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { cardPresentation, useNativeTheme } from "@/theme";
import { NativeText } from "./native-text";
import { useReduceMotion } from "./use-reduce-motion";

/** Close after the gesture even if a failed request leaves the row in place. */
export function SwipeAction({
  children,
  enabled,
  label,
  onAction,
  edge = "end",
  radius,
  tone = "neutral",
}: {
  children: ReactNode;
  enabled: boolean;
  label: string;
  onAction: () => void;
  edge?: "start" | "end";
  /** Square for a row inside a card, which cuts its own corners. */
  radius?: 0;
  tone?: "neutral" | "success";
}) {
  const swipe = useRef<SwipeableMethods>(null);
  const reduceMotion = useReduceMotion();
  const { manifest } = useNativeTheme();
  const { colors, spacing, typography } = manifest;
  const { fontScale, width } = useWindowDimensions();
  const left = (edge === "start") !== I18nManager.isRTL;
  const success = tone === "success";
  const action = () => (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        backgroundColor: success ? colors.success : colors.secondaryContainer,
        borderRadius: radius ?? cardPresentation(manifest).borderRadius,
        justifyContent: "center",
        paddingHorizontal: spacing.medium,
        width: Math.min(width * 0.65, 112 * Math.max(1, fontScale)),
      }}
    >
      <NativeText
        style={[
          typography.labelLarge,
          { color: success ? colors.onSuccess : colors.onSecondaryContainer },
        ]}
      >
        {label}
      </NativeText>
    </View>
  );
  return (
    <Swipeable
      ref={swipe}
      enabled={enabled}
      // The library clips to a square, which cuts the shadow and corners of a card.
      containerStyle={{ overflow: "visible" }}
      friction={1.6}
      overshootLeft={false}
      overshootRight={false}
      leftThreshold={72}
      rightThreshold={72}
      renderLeftActions={left ? action : undefined}
      renderRightActions={left ? undefined : action}
      onSwipeableOpen={() => {
        if (reduceMotion) swipe.current?.reset();
        else swipe.current?.close();
        if (enabled) onAction();
      }}
    >
      {children}
    </Swipeable>
  );
}
