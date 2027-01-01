import { NativeText as Text } from "@/components/native-text";
import {
  createContext,
  useContext,
  useState,
  useRef,
  useEffect,
  useEffectEvent,
  type PropsWithChildren,
} from "react";
import { ModalBottomSheet, programmatic } from "@swmansion/react-native-bottom-sheet";
import { BackHandler, StyleSheet, useWindowDimensions, View } from "react-native";
import {
  KeyboardAwareScrollView,
  type KeyboardAwareScrollViewRef,
  useReanimatedKeyboardAnimation,
} from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { IconButton } from "@/components/ui";
import { useNativeTheme } from "@/theme";

const drawerInputSpace = createContext<(height: number) => void>(() => {});
/** Reserve visible room for an input's inline suggestions above the keyboard. */
export function useDrawerInputSpace() {
  return useContext(drawerInputSpace);
}

/**
 * `compact` sizes the sheet to its content, up to the full height, for short
 * menus, filters and confirmations. Leave it off for search, forms and lists
 * that load while the sheet is open.
 */
export function BottomDrawer({
  children,
  closeButton = true,
  compact = false,
  dismissible = true,
  onDismiss,
  open,
  title,
}: PropsWithChildren<{
  /** Turn off only when the content has its own cancel button. */
  closeButton?: boolean;
  compact?: boolean;
  /** Turn off while an action is running, so a drag or outside press cannot hide its result. */
  dismissible?: boolean;
  onDismiss: () => void;
  open: boolean;
  title: string;
}>) {
  const [inputSpace, setInputSpace] = useState(0);
  const scroll = useRef<KeyboardAwareScrollViewRef>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => scroll.current?.assureFocusedInputVisible());
    return () => cancelAnimationFrame(frame);
  }, [inputSpace]);
  // The sheet library does not hear Android's back, which would leave the page under the sheet.
  const goBack = useEffectEvent(() => {
    if (dismissible) onDismiss();
  });
  useEffect(() => {
    if (!open) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      goBack();
      return true;
    });
    return () => subscription.remove();
  }, [open]);
  const theme = useNativeTheme();
  const { colors, shape, spacing, typography } = theme.manifest;
  const insets = useSafeAreaInsets();
  const fullHeight = useWindowDimensions().height * 0.9;
  const restingBottomPadding = Math.max(spacing.extraLarge, insets.bottom + spacing.small);
  const { height: keyboardTranslation } = useReanimatedKeyboardAnimation();
  const keyboardPaddingStyle = useAnimatedStyle(() => ({
    paddingBottom: Math.max(0, -keyboardTranslation.value),
  }));

  return (
    <ModalBottomSheet
      nativeOverlay
      animateContentHeight={false}
      detents={[dismissible ? 0 : programmatic(0), compact ? "content" : fullHeight]}
      index={open ? 1 : 0}
      onIndexChange={(index) => {
        if (index === 0) onDismiss();
      }}
      scrimColor={colors.scrim}
      surface={
        <View
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: colors.surface,
              borderTopLeftRadius: shape.extraLarge,
              borderTopRightRadius: shape.extraLarge,
            },
          ]}
        />
      }
    >
      <Animated.View
        style={[
          styles.drawer,
          compact ? { maxHeight: fullHeight } : { flex: 1, height: fullHeight },
          keyboardPaddingStyle,
        ]}
      >
        <View
          style={[
            styles.handle,
            {
              backgroundColor: colors.outlineVariant,
              marginTop: spacing.medium,
            },
          ]}
        />
        <View
          style={[styles.heading, { paddingHorizontal: spacing.large, paddingTop: spacing.medium }]}
        >
          <Text
            accessibilityRole="header"
            style={[styles.title, typography.titleLarge, { color: colors.onSurface }]}
          >
            {title}
          </Text>
          {closeButton && dismissible ? (
            <IconButton label="Close" role="close" onPress={onDismiss} />
          ) : null}
        </View>
        <drawerInputSpace.Provider value={setInputSpace}>
          <KeyboardAwareScrollView
            ref={scroll}
            bottomOffset={18 + Math.min(inputSpace, 160)}
            contentContainerStyle={{
              gap: spacing.large,
              padding: spacing.large,
              // Inside the scroll, so long content runs to the edge of the sheet.
              paddingBottom: restingBottomPadding,
            }}
            contentInsetAdjustmentBehavior="never"
            keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            style={compact ? styles.compactScroll : styles.scroll}
          >
            {children}
          </KeyboardAwareScrollView>
        </drawerInputSpace.Provider>
      </Animated.View>
    </ModalBottomSheet>
  );
}

const styles = StyleSheet.create({
  compactScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  drawer: {
    overflow: "hidden",
  },
  handle: {
    alignSelf: "center",
    borderRadius: 999,
    height: 5,
    width: 42,
  },
  heading: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
  },
  scroll: {
    flex: 1,
  },
  title: {
    flex: 1,
  },
});
