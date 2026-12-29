import { NativeText as Text } from "@/components/native-text";
import { Redirect, Stack } from "expo-router";
import { useMemo, useState, useSyncExternalStore } from "react";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BodyText, ContentSection, Screen, SectionHeader } from "@/components/ui";
import { RadioRow, RowGroup } from "@/components/pressable-row";
import {
  getToken,
  getWorkspaceId,
  subscribeToken,
  subscribeWorkspaceId,
} from "@/lib/api/token-store";
import { errorHaptic } from "@/lib/haptics";
import { getServer, subscribeServer } from "@/lib/server";
import {
  appearanceLayoutPresentation,
  getThemePreference,
  NATIVE_CONTROL_METRICS,
  saveThemePreference,
  subscribeThemePreference,
  themePreviewPresentation,
  type NativeActionStyle,
  type NativeTextRole,
  type NativeThemePreference,
  useNativeTheme,
} from "@/theme";
import { themeAvailabilityMessage } from "@/theme/appearance";

const APPEARANCE_OPTIONS: readonly {
  value: NativeThemePreference;
  label: string;
  description: string;
}[] = [
  {
    value: "system",
    label: "Use device setting",
    description: "Matches your phone.",
  },
  { value: "light", label: "Light", description: "Always use light mode." },
  { value: "dark", label: "Dark", description: "Always use dark mode." },
];

export default function AppearanceScreen() {
  const theme = useNativeTheme();
  const preference = useSyncExternalStore(subscribeThemePreference, getThemePreference);
  const insets = useSafeAreaInsets();
  const appearanceLayout = appearanceLayoutPresentation(useWindowDimensions().fontScale);
  const server = useSyncExternalStore(subscribeServer, getServer);
  const token = useSyncExternalStore(subscribeToken, getToken);
  const workspaceId = useSyncExternalStore(subscribeWorkspaceId, getWorkspaceId);
  const [preferencePending, setPreferencePending] = useState<NativeThemePreference | null>(null);
  const [preferenceError, setPreferenceError] = useState<string | null>(null);
  const { colors, spacing, typography } = theme.manifest;

  async function chooseAppearance(value: NativeThemePreference) {
    if (value === preference || preferencePending) return;
    setPreferenceError(null);
    setPreferencePending(value);
    try {
      await saveThemePreference(value);
    } catch {
      setPreferenceError("Could not save your appearance. Try again.");
      void errorHaptic();
    } finally {
      setPreferencePending(null);
    }
  }

  const currentThemeNote = useMemo(
    () => themeAvailabilityMessage(theme.source, theme.effectiveScheme),
    [theme.effectiveScheme, theme.source],
  );

  if (!server || !token || !workspaceId) return <Redirect href="/" />;

  return (
    <Screen safeTop={false}>
      <Stack.Screen
        options={{
          title: "Appearance",
          headerShown: true,
          headerBackTitle: "Back",
        }}
      />
      <ScrollView
        contentContainerStyle={[
          {
            paddingBottom: Math.max(48, insets.bottom + spacing.large),
            paddingHorizontal: spacing.large,
            paddingTop: spacing.small,
          },
        ]}
        contentInsetAdjustmentBehavior="automatic"
      >
        <BodyText>Choose how OpenPost looks on this device.</BodyText>

        <View style={{ gap: spacing.extraLarge }}>
          <ThemePreview />

          <View>
            <RowGroup
              title="Color scheme"
              accessibilityLabel="Color scheme"
              accessibilityRole="radiogroup"
            >
              {APPEARANCE_OPTIONS.map((option) => (
                <RadioRow
                  key={option.value}
                  title={option.label}
                  detail={option.description}
                  selected={preference === option.value}
                  busy={preferencePending === option.value}
                  onPress={() => void chooseAppearance(option.value)}
                />
              ))}
            </RowGroup>
            {preferenceError ? (
              <BodyText
                accessibilityRole="alert"
                style={{ color: colors.error, marginTop: spacing.small }}
              >
                {preferenceError}
              </BodyText>
            ) : null}
          </View>

          <View>
            <SectionHeader label="Workspace theme" />
            <ContentSection
              style={{
                gap: spacing.medium,
                paddingVertical: spacing.large,
              }}
            >
              <View
                style={[
                  styles.themeSummary,
                  appearanceLayout.stackContent && styles.stackedContentRow,
                  { gap: spacing.medium },
                ]}
              >
                <ThemeSwatches
                  colors={[colors.primary, colors.surfaceContainer, colors.onSurface]}
                />
                <View
                  style={[
                    styles.optionCopy,
                    appearanceLayout.stackContent && styles.stackedContentCopy,
                  ]}
                >
                  <Text
                    lineBreakStrategyIOS="push-out"
                    style={[typography.titleMedium, { color: colors.onSurface }]}
                    textBreakStrategy="balanced"
                  >
                    {theme.displayName}
                  </Text>
                  <BodyText>{currentThemeNote}</BodyText>
                </View>
              </View>
              <BodyText>Choose and edit themes in OpenPost on the web.</BodyText>
            </ContentSection>
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}

function ThemePreview() {
  const theme = useNativeTheme();
  const { colors, shape } = theme.manifest;
  const preview = themePreviewPresentation(theme.manifest);
  return (
    <View
      accessible
      accessibilityLabel={`${theme.displayName} theme preview in ${theme.effectiveScheme} mode`}
      style={[
        styles.preview,
        {
          backgroundColor: colors.background,
          borderColor: colors.outlineVariant,
          borderRadius: preview.frameRadius,
          gap: preview.frameGap,
          padding: preview.framePadding,
        },
      ]}
    >
      <View style={styles.previewChrome}>
        <View
          style={[
            styles.previewMark,
            { backgroundColor: colors.primary, borderRadius: shape.extraSmall },
          ]}
        />
        <View style={[styles.previewLine, { backgroundColor: colors.onSurface }]} />
        <View style={styles.previewDots}>
          <View style={[styles.previewDot, { backgroundColor: colors.outlineVariant }]} />
          <View style={[styles.previewDot, { backgroundColor: colors.outlineVariant }]} />
        </View>
      </View>
      <View style={[styles.previewBody, { gap: preview.contentGap }]}>
        <Text
          lineBreakStrategyIOS="push-out"
          style={[preview.title, styles.previewText, { color: colors.onSurface }]}
          textBreakStrategy="balanced"
        >
          A clear place to work
        </Text>
        <Text style={[preview.body, styles.previewText, { color: colors.onSurfaceVariant }]}>
          Shape drafts, reviews, and publishing around your team.
        </Text>
        <View
          style={[
            styles.previewCard,
            {
              ...preview.card,
              gap: preview.contentGap,
              padding: preview.cardPadding,
            },
          ]}
        >
          <View style={styles.previewCardHeader}>
            <View
              style={[
                styles.previewStatus,
                {
                  backgroundColor: colors.primaryContainer,
                  borderRadius: shape.full,
                },
              ]}
            />
            <Text
              style={[preview.metadata, styles.previewText, { color: colors.onSurfaceVariant }]}
            >
              Ready to review
            </Text>
          </View>
          <View style={styles.previewActions}>
            <PreviewAction
              label="Review"
              presentation={preview.ordinaryAction}
              radius={preview.actionRadius}
              textStyle={preview.metadata}
            />
            <PreviewAction
              label="New draft"
              presentation={preview.focalAction}
              radius={preview.actionRadius}
              textStyle={preview.metadata}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

function PreviewAction({
  label,
  presentation,
  radius,
  textStyle,
}: {
  label: string;
  presentation: NativeActionStyle;
  radius: number;
  textStyle: NativeTextRole;
}) {
  const hasDepth = presentation.depth > 0;
  return (
    <View
      style={[
        styles.previewAction,
        {
          backgroundColor: presentation.container,
          borderBottomColor: hasDepth ? presentation.depthColor : presentation.border,
          borderBottomWidth: hasDepth
            ? Math.max(presentation.borderWidth, presentation.depth)
            : presentation.borderWidth,
          borderColor: presentation.border,
          borderRadius: radius,
          borderWidth: presentation.borderWidth,
        },
      ]}
    >
      <Text
        style={[
          textStyle,
          styles.previewActionLabel,
          {
            color: presentation.content,
            textDecorationLine: presentation.underline ? "underline" : "none",
          },
        ]}
      >
        {label}
      </Text>
    </View>
  );
}

function ThemeSwatches({ colors }: { colors: readonly [string, string, string] }) {
  const theme = useNativeTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.swatches,
        {
          backgroundColor: theme.manifest.colors.outline,
          borderColor: theme.manifest.colors.outline,
          borderRadius: theme.manifest.shape.small,
        },
      ]}
    >
      {colors.map((color, index) => (
        <View key={`${color}-${index}`} style={[styles.swatch, { backgroundColor: color }]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  optionCopy: {
    flex: 1,
    gap: 2,
  },
  preview: {
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 236,
    overflow: "hidden",
  },
  previewAction: {
    alignItems: "center",
    justifyContent: "center",
    maxWidth: "100%",
    minHeight: NATIVE_CONTROL_METRICS.buttonMinHeight,
    minWidth: 88,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  previewActionLabel: {
    flexShrink: 1,
    textAlign: "center",
  },
  previewActions: {
    alignItems: "flex-end",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "flex-end",
  },
  previewBody: {
    justifyContent: "center",
  },
  previewCard: {
    borderWidth: StyleSheet.hairlineWidth,
  },
  previewCardHeader: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 7,
  },
  previewChrome: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  previewDot: {
    borderRadius: 3,
    height: 6,
    width: 6,
  },
  previewDots: {
    flexDirection: "row",
    gap: 5,
  },
  previewLine: {
    borderRadius: 3,
    height: 6,
    opacity: 0.75,
    width: 54,
  },
  previewMark: {
    height: 14,
    width: 14,
  },
  previewStatus: {
    height: 8,
    marginTop: 4,
    width: 8,
  },
  previewText: {
    flexShrink: 1,
  },
  swatch: {
    flex: 1,
  },
  swatches: {
    borderWidth: 1,
    flexDirection: "row",
    gap: 1,
    height: 42,
    overflow: "hidden",
    padding: 1,
    width: 54,
  },
  stackedContentCopy: {
    alignSelf: "stretch",
    flex: 0,
  },
  stackedContentRow: {
    alignItems: "flex-start",
    flexDirection: "column",
  },
  themeSummary: {
    alignItems: "center",
    flexDirection: "row",
  },
});
