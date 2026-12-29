import { useRef, type ReactNode } from "react";
import { I18nManager, useWindowDimensions, View } from "react-native";
import Swipeable, { type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { useNativeTheme } from "@/theme";
import { NativeText } from "./native-text";
import { useReduceMotion } from "./use-reduce-motion";

/** Close after the gesture even if a failed request leaves the row in place. */
export function SwipeAction({
  children,
  enabled,
  label,
  onAction,
  edge = "end",
  tone = "neutral",
}: {
  children: ReactNode;
  enabled: boolean;
  label: string;
  onAction: () => void;
  edge?: "start" | "end";
  tone?: "neutral" | "success";
}) {
  const swipe = useRef<SwipeableMethods>(null);
  const reduceMotion = useReduceMotion();
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const { fontScale, width } = useWindowDimensions();
  const left = (edge === "start") !== I18nManager.isRTL;
  const success = tone === "success";
  const action = () => (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        backgroundColor: success ? colors.success : colors.secondaryContainer,
        borderRadius: shape.medium,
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
