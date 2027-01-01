import { NativeText as Text } from "@/components/native-text";
import { forwardRef, isValidElement, useCallback, useMemo, useRef } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
  type ImageStyle,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Image, type ImageContentFit } from "expo-image";
import { SafeAreaView, type Edge } from "react-native-safe-area-context";

import { useReduceMotion } from "./use-reduce-motion";
import { DitherPressable } from "./dither-pressable";
import { RoleIcon, type IconRole } from "./role-icon";
import { nativeDitherActionMaterial } from "@/theme/action-material";

import { STATUS_LABEL } from "@/lib/format";
import { pressHaptic } from "@/lib/haptics";
import {
  useAndroidImageKeyboard,
  type AndroidImageKeyboardOptions,
} from "@/lib/rich-content-native";
import { ThemeIcon } from "@/components/theme-icon";
import {
  actionPresentation,
  buttonRadius,
  cardPresentation,
  emptyStatePresentation,
  inputPresentation,
  NATIVE_CONTROL_METRICS,
  sidebarDecorationWidth,
  themeAssetFor,
  type NativeActionIntent,
  type NativeColorRoles,
  type NativeIconRole,
  type NativeThemeAssetSlot,
  useNativeTheme,
  withAlpha,
} from "@/theme";

export type AppColors = NativeColorRoles;

export function useColors(): AppColors {
  return useNativeTheme().manifest.colors;
}

export function Screen({
  children,
  style,
  safeTop = true,
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  safeTop?: boolean;
}) {
  const theme = useNativeTheme();
  const colors = theme.manifest.colors;
  const { width: viewportWidth } = useWindowDimensions();
  const edges: Edge[] = safeTop ? ["top", "left", "right"] : ["left", "right"];
  return (
    <SafeAreaView edges={edges} style={{ flex: 1, backgroundColor: colors.background }}>
      <ThemeAsset slot="background-texture" contentFit="cover" style={StyleSheet.absoluteFill} />
      <ThemeAsset
        slot="sidebar-decoration"
        style={[
          styles.sidebarDecoration,
          { width: sidebarDecorationWidth(theme.manifest, viewportWidth) },
        ]}
      />
      <ThemeAsset
        slot="header-decoration"
        style={[styles.headerDecoration, { height: theme.manifest.shell.headerHeight }]}
      />
      <View
        style={[styles.screenContent, { maxWidth: theme.manifest.shell.contentMaxWidth }, style]}
      >
        {children}
      </View>
    </SafeAreaView>
  );
}

export function Card({ children, style, ...props }: React.ComponentProps<typeof View>) {
  const theme = useNativeTheme();
  const { spacing } = theme.manifest;
  const presentation = cardPresentation(theme.manifest);
  return (
    <View
      {...props}
      style={[
        styles.card,
        {
          ...presentation,
          padding: spacing.large,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** Words or controls straight on the canvas. Things and figures go in a `Card`. */
export function ContentSection({ style, ...props }: React.ComponentProps<typeof View>) {
  const { spacing } = useNativeTheme().manifest;
  return (
    <View {...props} style={[{ gap: spacing.small, paddingVertical: spacing.medium }, style]} />
  );
}

export function SectionHeader({ label }: { label: string }) {
  const theme = useNativeTheme();
  return (
    <Text
      accessibilityRole="header"
      style={[
        theme.manifest.typography.titleMedium,
        {
          color: theme.manifest.colors.onSurfaceVariant,
          marginBottom: 10,
          marginHorizontal: 6,
        },
      ]}
    >
      {label}
    </Text>
  );
}

export function PageTitle({
  accessibilityRole = "header",
  style,
  ...props
}: React.ComponentProps<typeof Text>) {
  const theme = useNativeTheme();
  return (
    <Text
      {...props}
      accessibilityRole={accessibilityRole}
      style={[
        theme.manifest.typography.headlineLarge,
        { color: theme.manifest.colors.onSurface },
        style,
      ]}
    />
  );
}

export function ContentTitle({
  accessibilityRole = "header",
  style,
  ...props
}: React.ComponentProps<typeof Text>) {
  const theme = useNativeTheme();
  return (
    <Text
      {...props}
      accessibilityRole={accessibilityRole}
      style={[
        theme.manifest.typography.titleMedium,
        { color: theme.manifest.colors.onSurface },
        style,
      ]}
    />
  );
}

export function Button({
  title,
  icon,
  display = "label",
  onPress,
  intent = "primary",
  disabled,
  loading = false,
  accessibilityRole = "button",
  accessibilityHint,
  accessibilityLabel,
  accessibilityState,
  style,
}: {
  title: string;
  icon?: IconRole;
  display?: "label" | "icon";
  onPress: () => void;
  intent?: NativeActionIntent;
  disabled?: boolean;
  loading?: boolean;
  accessibilityRole?: React.ComponentProps<typeof Pressable>["accessibilityRole"];
  accessibilityHint?: string;
  accessibilityLabel?: string;
  accessibilityState?: React.ComponentProps<typeof Pressable>["accessibilityState"];
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useNativeTheme();
  const presentation = actionPresentation(theme.manifest, intent);
  const quiet = intent === "quiet" || intent === "link";
  const inactive = Boolean(disabled || loading);
  const material = useMemo(
    () =>
      theme.manifest.components.button === "dither"
        ? nativeDitherActionMaterial(presentation, theme.manifest.colors.background, {
            focusColor: theme.manifest.colors.focus,
          })
        : undefined,
    [presentation, theme.manifest],
  );
  const reduced = useReduceMotion();
  const hasDepth = !inactive && presentation.depth > 0;
  return (
    <DitherPressable
      radius={buttonRadius(theme.manifest)}
      textureInk={inactive || quiet ? undefined : material?.ink}
      textureAtRest={intent === "primary" || intent === "focal"}
      textureOpacity={material?.opacity}
      focusColor={material?.focus ?? theme.manifest.colors.focus}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityHint={accessibilityHint}
      accessibilityState={{
        ...accessibilityState,
        disabled: inactive,
        busy: loading,
      }}
      disabled={inactive}
      onPressIn={() => void pressHaptic()}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: inactive
            ? theme.manifest.colors.surfaceContainerHigh
            : pressed && quiet
              ? presentation.pressedContainer
              : presentation.container,
          borderColor: inactive ? theme.manifest.colors.outlineVariant : presentation.border,
          borderBottomColor: inactive
            ? theme.manifest.colors.outlineVariant
            : hasDepth
              ? presentation.depthColor
              : presentation.border,
          borderBottomWidth: hasDepth
            ? Math.max(presentation.borderWidth, pressed ? 0 : presentation.depth)
            : presentation.borderWidth,
          borderRadius: buttonRadius(theme.manifest),
          borderWidth: presentation.borderWidth,
          opacity: 1,
          paddingHorizontal:
            display === "icon" ? theme.manifest.spacing.medium : theme.manifest.spacing.large,
          paddingVertical: theme.manifest.spacing.small,
          transform:
            pressed && hasDepth && !reduced ? [{ translateY: presentation.depth }] : undefined,
        },
        style,
      ]}
    >
      {({ pressed }) => {
        const contentColor = inactive
          ? theme.manifest.colors.onSurfaceVariant
          : pressed && quiet
            ? presentation.pressedContent
            : (material?.content ?? presentation.content);
        return loading ? (
          <ActivityIndicator color={contentColor} />
        ) : (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: theme.manifest.spacing.small,
              flexShrink: 1,
            }}
          >
            {icon ? <RoleIcon role={icon} size={20} tintColor={contentColor} /> : null}
            {display === "icon" && icon ? null : (
              <Text
                style={[
                  theme.manifest.typography.labelLarge,
                  {
                    color: contentColor,
                    flexShrink: 1,
                    textAlign: "center",
                    textDecorationLine: presentation.underline ? "underline" : "none",
                  },
                ]}
              >
                {title}
              </Text>
            )}
          </View>
        );
      }}
    </DitherPressable>
  );
}

export type TextFieldProps = React.ComponentPropsWithoutRef<typeof TextInput> & {
  imageKeyboard?: AndroidImageKeyboardOptions;
};

export const TextField = forwardRef<TextInput, TextFieldProps>(function TextField(
  { imageKeyboard, style, ...props },
  forwardedRef,
) {
  const theme = useNativeTheme();
  const { colors, typography } = theme.manifest;
  const presentation = inputPresentation(theme.manifest);
  const { fontScale } = useWindowDimensions();
  const inputRef = useRef<TextInput | null>(null);
  useAndroidImageKeyboard(inputRef, imageKeyboard);
  const setInputRef = useCallback(
    (instance: TextInput | null) => {
      inputRef.current = instance;
      if (typeof forwardedRef === "function") {
        forwardedRef(instance);
      } else if (forwardedRef) {
        forwardedRef.current = instance;
      }
    },
    [forwardedRef],
  );

  return (
    <TextInput
      ref={setInputRef}
      placeholderTextColor={colors.onSurfaceVariant}
      {...props}
      style={[
        styles.textField,
        typography.bodyLarge,
        {
          ...presentation,
          color: colors.onSurface,
          paddingHorizontal: theme.manifest.spacing.medium,
        },
        style,
        process.env.EXPO_OS === "ios" && fontScale > 1 && { lineHeight: undefined },
      ]}
    />
  );
});

function ThemeAsset({
  contentFit = "contain",
  slot,
  style,
}: {
  contentFit?: ImageContentFit;
  slot: NativeThemeAssetSlot;
  style?: StyleProp<ImageStyle>;
}) {
  const asset = themeAssetFor(useNativeTheme(), slot);
  if (!asset) return null;
  const isIllustration = slot === "empty-state-illustration" || slot === "loading-illustration";
  return (
    <Image
      accessibilityLabel={isIllustration ? asset.alt : undefined}
      accessibilityRole={isIllustration && asset.alt ? "image" : undefined}
      accessible={isIllustration && Boolean(asset.alt)}
      contentFit={contentFit}
      pointerEvents="none"
      source={{ uri: asset.uri }}
      style={style}
    />
  );
}

export interface EmptyStateAction {
  icon?: IconRole;
  /** Defaults to `ordinary`, because the screen usually has its own filled action. */
  intent?: NativeActionIntent;
  label: string;
  onPress: () => void;
}

function isEmptyStateAction(
  action: EmptyStateAction | React.ReactNode,
): action is EmptyStateAction {
  return (
    typeof action === "object" && action !== null && !isValidElement(action) && "label" in action
  );
}

/** Give it an `action` whenever the person can do something about the empty screen. */
export function EmptyState({
  action,
  body,
  iconRole = "drafts",
  title,
}: {
  action?: EmptyStateAction | React.ReactNode;
  body?: string;
  iconRole?: NativeIconRole;
  title: string;
}) {
  const theme = useNativeTheme();
  const presentation = emptyStatePresentation(theme.manifest);
  const illustration = themeAssetFor(theme, "empty-state-illustration");
  return (
    <View
      style={[
        styles.state,
        {
          backgroundColor: presentation.framed ? theme.manifest.colors.surface : "transparent",
          borderColor: theme.manifest.colors.outlineVariant,
          borderRadius: theme.manifest.shape.medium,
          borderWidth: presentation.framed ? 1 : 0,
          gap: theme.manifest.spacing.small,
          padding: theme.manifest.spacing.large,
        },
      ]}
    >
      {presentation.illustrated && illustration ? (
        <ThemeAsset slot="empty-state-illustration" style={styles.stateIllustration} />
      ) : presentation.illustrated ? (
        <View
          importantForAccessibility="no-hide-descendants"
          style={[
            styles.emptyStateFallback,
            {
              backgroundColor: theme.manifest.colors.primaryContainer,
              borderRadius: theme.manifest.shape.large,
            },
          ]}
        >
          <ThemeIcon
            role={iconRole}
            size={36}
            tintColor={theme.manifest.colors.onPrimaryContainer}
          />
        </View>
      ) : null}
      <ContentTitle style={styles.stateText}>{title}</ContentTitle>
      {body ? <BodyText style={styles.stateText}>{body}</BodyText> : null}
      {isEmptyStateAction(action) ? (
        <Button
          title={action.label}
          icon={action.icon}
          intent={action.intent ?? "ordinary"}
          onPress={action.onPress}
          style={styles.stateAction}
        />
      ) : (
        action
      )}
    </View>
  );
}

export function IconButton({
  disabled = false,
  label,
  role,
  onPress,
  color,
}: {
  disabled?: boolean;
  label: string;
  role: IconRole;
  onPress: () => void;
  color?: string;
}) {
  const theme = useNativeTheme();
  const colors = theme.manifest.colors;
  const presentation = actionPresentation(theme.manifest, "ordinary");
  const material = useMemo(
    () =>
      theme.manifest.components.button === "dither"
        ? nativeDitherActionMaterial(
            { ...presentation, content: color ?? presentation.content },
            colors.background,
            { focusColor: colors.focus },
          )
        : undefined,
    [presentation, color, colors, theme.manifest.components.button],
  );
  return (
    <DitherPressable
      radius={buttonRadius(theme.manifest)}
      textureInk={material?.ink}
      textureAtRest={false}
      textureOpacity={material?.opacity}
      focusColor={material?.focus ?? theme.manifest.colors.focus}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      accessibilityState={{ disabled }}
      hitSlop={4}
      onPressIn={() => void pressHaptic()}
      onPress={onPress}
      style={[
        styles.iconButton,
        {
          borderRadius: buttonRadius(theme.manifest),
        },
      ]}
    >
      <RoleIcon
        role={role}
        size={24}
        tintColor={material?.content ?? color ?? presentation.content}
      />
    </DitherPressable>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const theme = useNativeTheme();
  const colors = theme.manifest.colors;
  const color = colors.status[status as keyof typeof colors.status] ?? colors.onSurfaceVariant;
  return (
    <View
      style={[
        styles.badge,
        {
          backgroundColor: withAlpha(color, 0.15),
          borderRadius: theme.manifest.shape.full,
        },
      ]}
    >
      <View style={[styles.badgeDot, { backgroundColor: color }]} />
      <Text style={[theme.manifest.typography.labelMedium, { color, flexShrink: 1 }]}>
        {STATUS_LABEL[status] ?? status}
      </Text>
    </View>
  );
}

export function BodyText({ children, style, ...props }: React.ComponentProps<typeof Text>) {
  const theme = useNativeTheme();
  return (
    <Text
      style={[
        theme.manifest.typography.bodyMedium,
        { color: theme.manifest.colors.onSurfaceVariant },
        style,
      ]}
      {...props}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  card: {
    shadowOffset: { height: 4, width: 0 },
  },
  // No `maxWidth: "100%"`: Android then rounds some labels a pixel short and drops their last word.
  button: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: NATIVE_CONTROL_METRICS.buttonMinHeight,
  },
  textField: {
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: NATIVE_CONTROL_METRICS.textFieldMinHeight,
  },
  iconButton: {
    alignItems: "center",
    height: NATIVE_CONTROL_METRICS.iconButtonSize,
    justifyContent: "center",
    width: NATIVE_CONTROL_METRICS.iconButtonSize,
  },
  badge: {
    maxWidth: "100%",
    alignItems: "center",
    alignSelf: "flex-start",
    flexDirection: "row",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  badgeDot: {
    borderRadius: 3,
    height: 6,
    width: 6,
  },
  screenContent: {
    alignSelf: "center",
    flex: 1,
    width: "100%",
  },
  sidebarDecoration: {
    bottom: 0,
    start: 0,
    opacity: 0.96,
    position: "absolute",
    top: 0,
    width: "28%",
  },
  headerDecoration: {
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  state: {
    alignItems: "center",
    justifyContent: "center",
  },
  stateIllustration: {
    aspectRatio: 1.6,
    maxHeight: 180,
    width: "100%",
  },
  stateText: {
    textAlign: "center",
  },
  stateAction: {
    marginTop: 8,
  },
  emptyStateFallback: {
    alignItems: "center",
    height: 72,
    justifyContent: "center",
    width: 72,
  },
});
