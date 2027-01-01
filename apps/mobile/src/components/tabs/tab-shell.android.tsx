import { Tabs } from "expo-router/js-tabs";
import { useEffect, useMemo } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { SvgXml } from "react-native-svg";

import { DitherPressable } from "@/components/dither-pressable";
import { NativeText } from "@/components/native-text";
import { ThemeIcon } from "@/components/theme-icon";
import { useReduceMotion } from "@/components/use-reduce-motion";
import { pressHaptic, selectionHaptic } from "@/lib/haptics";
import { useUnreadCount } from "@/lib/inbox/use-unread-count";
import { openComposer } from "@/lib/open-composer";
import { useWorkspaceCapabilities } from "@/lib/queries";
import { actionPresentation, useNativeTheme, withAlpha, type NativeIconRole } from "@/theme";
import { nativeDitherActionMaterial } from "@/theme/action-material";

const BAR_HEIGHT = 64;
const BAR_MARGIN = 12;
const FADE_ABOVE = 36;
const PRESS_TIMING = { duration: 140, easing: Easing.out(Easing.cubic) };

const TABS = [
  { name: "today", label: "Today", icon: "today" },
  { name: "posts", label: "Posts", icon: "calendar" },
  { name: "inbox", label: "Inbox", icon: "chat" },
  { name: "analytics", label: "Analytics", icon: "analytics" },
] as const satisfies readonly { name: string; label: string; icon: NativeIconRole }[];

/** Android has no bar of its own to keep, so ours floats: four places in a pill, and one button. */
export function TabShell() {
  const { colors } = useNativeTheme().manifest;
  return (
    <Tabs
      screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.background } }}
      tabBar={({ state, navigation }) => (
        <FloatingTabBar
          current={state.routes[state.index]?.name ?? "today"}
          onSelect={(name) => {
            const route = state.routes.find((candidate) => candidate.name === name);
            if (!route) return;
            const event = navigation.emit({
              type: "tabPress",
              target: route.key,
              canPreventDefault: true,
            });
            if (!event.defaultPrevented) navigation.navigate(name);
          }}
        />
      )}
    >
      {TABS.map(({ name, label }) => (
        <Tabs.Screen key={name} name={name} options={{ title: label }} />
      ))}
      <Tabs.Screen name="write" options={{ href: null }} />
    </Tabs>
  );
}

/** Room a tab's list needs below its last row, so nothing stays under the floating bar. */
export function useTabBarSpace(): number {
  return BAR_HEIGHT + useBarBottom() + BAR_MARGIN;
}

function useBarBottom(): number {
  return Math.max(useSafeAreaInsets().bottom, 4) + BAR_MARGIN / 2;
}

function FloatingTabBar({
  current,
  onSelect,
}: {
  current: string;
  onSelect: (name: string) => void;
}) {
  const { colors, shape, typography } = useNativeTheme().manifest;
  const canEdit = Boolean(useWorkspaceCapabilities()?.can_edit);
  const unread = useUnreadCount();
  const bottom = useBarBottom();
  // Large text would push four labels into each other; the icons keep their spoken names.
  const showLabels = useWindowDimensions().fontScale <= 1.3;
  return (
    <View pointerEvents="box-none" style={styles.host}>
      <CanvasFade height={BAR_HEIGHT + bottom + FADE_ABOVE} />
      <View pointerEvents="box-none" style={[styles.row, { marginBottom: bottom }]}>
        <View
          accessibilityRole="tablist"
          style={[
            styles.pill,
            {
              backgroundColor: colors.surfaceContainerHigh,
              borderColor: colors.outline,
              shadowColor: "#000000",
            },
          ]}
        >
          {TABS.map(({ name, label, icon }) => {
            const active = current === name;
            const badge = name === "inbox" ? unread : 0;
            return (
              <Pressable
                key={name}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                accessibilityLabel={badge > 0 ? `${label}, ${badge} unread` : label}
                android_ripple={{ color: colors.primaryContainer, borderless: true, radius: 36 }}
                onPress={() => {
                  if (!active) void selectionHaptic();
                  onSelect(name);
                }}
                style={styles.tab}
              >
                <ActiveTint color={colors.primaryContainer} shown={active} />
                <View>
                  <ThemeIcon
                    role={icon}
                    size={22}
                    tintColor={active ? colors.link : colors.onSurface}
                  />
                  {badge > 0 ? (
                    <View style={[styles.badge, { backgroundColor: colors.error }]}>
                      <NativeText
                        allowFontScaling={false}
                        style={[
                          typography.labelMedium,
                          styles.badgeText,
                          { color: colors.onError },
                        ]}
                      >
                        {badge > 99 ? "99+" : badge}
                      </NativeText>
                    </View>
                  ) : null}
                </View>
                {showLabels ? (
                  <NativeText
                    numberOfLines={1}
                    style={[
                      typography.labelMedium,
                      styles.label,
                      { color: active ? colors.onPrimaryContainer : colors.onSurface },
                    ]}
                  >
                    {label}
                  </NativeText>
                ) : null}
              </Pressable>
            );
          })}
        </View>
        {canEdit ? <WriteButton radius={shape.full} /> : null}
      </View>
    </View>
  );
}

function ActiveTint({ color, shown }: { color: string; shown: boolean }) {
  const reduceMotion = useReduceMotion();
  const progress = useSharedValue(shown ? 1 : 0);
  useEffect(() => {
    const target = shown ? 1 : 0;
    progress.set(reduceMotion ? target : withTiming(target, PRESS_TIMING));
  }, [progress, reduceMotion, shown]);
  const style = useAnimatedStyle(() => ({
    opacity: progress.get(),
    transform: [{ scaleX: 0.8 + 0.2 * progress.get() }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, styles.tint, { backgroundColor: color }, style]}
    />
  );
}

function WriteButton({ radius }: { radius: number }) {
  const { manifest } = useNativeTheme();
  const reduceMotion = useReduceMotion();
  const presentation = actionPresentation(manifest, "focal");
  const material = useMemo(
    () =>
      manifest.components.button === "dither"
        ? nativeDitherActionMaterial(presentation, manifest.colors.background)
        : undefined,
    [manifest, presentation],
  );
  const scale = useSharedValue(1);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.get() }] }));
  const scaleTo = (value: number) => scale.set(reduceMotion ? 1 : withTiming(value, PRESS_TIMING));
  return (
    <Animated.View style={style}>
      <DitherPressable
        accessibilityRole="button"
        accessibilityLabel="Write"
        focusColor={manifest.colors.focus}
        radius={radius}
        textureInk={material?.ink}
        textureOpacity={material?.opacity}
        onPressIn={() => scaleTo(0.94)}
        onPressOut={() => scaleTo(1)}
        onPress={() => {
          void pressHaptic();
          openComposer();
        }}
        style={[styles.write, { backgroundColor: presentation.container, borderRadius: radius }]}
      >
        <ThemeIcon role="compose" size={24} tintColor={material?.content ?? presentation.content} />
      </DitherPressable>
    </Animated.View>
  );
}

/** Rows fade into the canvas behind the bar instead of running under its edges. */
function CanvasFade({ height }: { height: number }) {
  const { background } = useNativeTheme().manifest.colors;
  const solid = withAlpha(background, 1);
  return (
    <View pointerEvents="none" style={[styles.fade, { height }]}>
      <SvgXml
        width="100%"
        height={height}
        preserveAspectRatio="none"
        xml={`<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${solid}" stop-opacity="0"/><stop offset="0.7" stop-color="${solid}" stop-opacity="1"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#f)"/></svg>`}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignItems: "center",
    borderRadius: 9,
    height: 18,
    justifyContent: "center",
    minWidth: 18,
    paddingHorizontal: 4,
    position: "absolute",
    start: 12,
    top: -7,
  },
  badgeText: { fontSize: 11.5, lineHeight: 15 },
  fade: { bottom: 0, end: 0, position: "absolute", start: 0 },
  host: { bottom: 0, end: 0, position: "absolute", start: 0 },
  label: { fontSize: 12, lineHeight: 15 },
  pill: {
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    elevation: 8,
    flex: 1,
    flexDirection: "row",
    height: BAR_HEIGHT,
    padding: 4,
  },
  row: {
    alignItems: "center",
    alignSelf: "center",
    flexDirection: "row",
    gap: 10,
    maxWidth: 480,
    paddingHorizontal: 16,
    width: "100%",
  },
  tab: { alignItems: "center", flex: 1, gap: 2, justifyContent: "center" },
  tint: { borderRadius: 999 },
  write: {
    alignItems: "center",
    elevation: 8,
    height: BAR_HEIGHT,
    justifyContent: "center",
    width: BAR_HEIGHT,
  },
});
