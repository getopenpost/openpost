import { useEffect, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { BodyText, Button, Card, Screen } from "./ui";
import { Brand } from "./brand";
import { NativeText } from "./native-text";
import { COLD_LOAD_DELAY_MS } from "../lib/query-presentation";
import { useNativeTheme } from "@/theme";

type QueryPlaceholderShape = "launch" | "list" | "calendar" | "detail" | "editor";

export function DelayedQueryPlaceholder({
  pending,
  shape = "list",
  offline = false,
}: {
  pending: boolean;
  shape?: QueryPlaceholderShape;
  offline?: boolean;
}) {
  if (!pending) return null;
  return <DelayedPlaceholderContent shape={shape} offline={offline} />;
}

function DelayedPlaceholderContent({
  shape,
  offline,
}: {
  shape: QueryPlaceholderShape;
  offline: boolean;
}) {
  const visible = useDelayedVisibility();
  if (!visible) return null;
  return <QueryPlaceholder shape={shape} offline={offline} />;
}

export function LaunchPlaceholder({ pending, offline }: { pending: boolean; offline: boolean }) {
  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.launchContent}>
        <Brand compact workspace style={styles.brand} />
        <DelayedQueryPlaceholder pending={pending} shape="launch" offline={offline} />
      </ScrollView>
    </Screen>
  );
}

export function QueryNotice({
  message,
  retry,
  offline = false,
}: {
  message: string;
  retry?: () => void;
  offline?: boolean;
}) {
  const colors = useNativeTheme().manifest.colors;
  return (
    <Card
      accessibilityLiveRegion="polite"
      style={[styles.notice, offline && { backgroundColor: colors.secondaryContainer }]}
    >
      <BodyText
        accessibilityRole={offline ? undefined : "alert"}
        style={offline ? { color: colors.onSecondaryContainer } : undefined}
      >
        {message}
      </BodyText>
      {retry ? (
        <Button title="Try again" intent="ordinary" onPress={retry} style={styles.retry} />
      ) : null}
    </Card>
  );
}

export function InitialQueryError({
  title,
  message,
  retry,
  secondaryAction,
}: {
  title: string;
  message: string;
  retry: () => void;
  secondaryAction?: { label: string; onPress: () => void };
}) {
  const { colors, typography } = useNativeTheme().manifest;
  return (
    <Card style={styles.error}>
      <NativeText
        accessibilityRole="header"
        style={[typography.titleMedium, { color: colors.onSurface }]}
      >
        {title}
      </NativeText>
      <BodyText accessibilityRole="alert">{message}</BodyText>
      <Button title="Try again" intent="ordinary" onPress={retry} />
      {secondaryAction ? (
        <Button title={secondaryAction.label} intent="quiet" onPress={secondaryAction.onPress} />
      ) : null}
    </Card>
  );
}

function QueryPlaceholder({ shape, offline }: { shape: QueryPlaceholderShape; offline: boolean }) {
  const theme = useNativeTheme();
  const { colors, shape: radii } = theme.manifest;
  if (shape === "calendar") {
    return (
      <View
        accessible
        accessibilityState={{ busy: true }}
        accessibilityRole="progressbar"
        accessibilityLabel={offline ? "Waiting for a connection" : "Loading content"}
        style={styles.placeholder}
      >
        <View style={styles.calendarWeekdays}>
          {Array.from({ length: 7 }, (_, index) => (
            <View
              key={index}
              style={[styles.calendarWeekday, { backgroundColor: colors.surfaceContainer }]}
            />
          ))}
        </View>
        <View style={styles.calendarGrid}>
          {Array.from({ length: 5 }, (_, week) => (
            <View key={week} style={styles.calendarWeek}>
              {Array.from({ length: 7 }, (_, day) => (
                <View
                  key={day}
                  style={[
                    styles.calendarDay,
                    { backgroundColor: colors.surfaceContainer, borderRadius: radii.medium },
                  ]}
                />
              ))}
            </View>
          ))}
        </View>
        <View
          style={[
            styles.placeholderSection,
            {
              backgroundColor: "transparent",
              borderBottomColor: colors.outlineVariant,
            },
          ]}
        >
          <View
            style={[styles.linePlaceholder, { backgroundColor: colors.surfaceContainerHigh }]}
          />
          <View
            style={[
              styles.linePlaceholder,
              styles.shortLine,
              { backgroundColor: colors.surfaceContainerHigh },
            ]}
          />
        </View>
        {offline ? <BodyText style={styles.offline}>Waiting for a connection.</BodyText> : null}
      </View>
    );
  }
  const cardCount = shape === "detail" ? 2 : 3;
  return (
    <View
      accessible
      accessibilityState={{ busy: true }}
      accessibilityRole="progressbar"
      accessibilityLabel={offline ? "Waiting for a connection" : "Loading content"}
      style={styles.placeholder}
    >
      <View
        style={[
          styles.titlePlaceholder,
          { backgroundColor: colors.surfaceContainer, borderRadius: radii.medium },
        ]}
      />
      {Array.from({ length: cardCount }, (_, index) => (
        <View
          key={index}
          style={[
            styles.placeholderSection,
            {
              backgroundColor: "transparent",
              borderBottomColor: colors.outlineVariant,
            },
            shape === "editor" && index === 0 && styles.editorCard,
          ]}
        >
          <View
            style={[
              styles.linePlaceholder,
              { backgroundColor: colors.surfaceContainerHigh },
              index === cardCount - 1 && styles.shortLine,
            ]}
          />
          <View
            style={[
              styles.linePlaceholder,
              styles.shortLine,
              { backgroundColor: colors.surfaceContainerHigh },
            ]}
          />
        </View>
      ))}
      {offline ? <BodyText style={styles.offline}>Waiting for a connection.</BodyText> : null}
    </View>
  );
}

function useDelayedVisibility(): boolean {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timeout = setTimeout(() => setVisible(true), COLD_LOAD_DELAY_MS);
    return () => clearTimeout(timeout);
  }, []);
  return visible;
}

const styles = StyleSheet.create({
  launchContent: {
    flexGrow: 1,
    paddingBottom: 40,
    paddingHorizontal: 20,
    paddingTop: 40,
  },
  brand: {
    marginBottom: 28,
  },
  placeholder: {
    gap: 12,
  },
  titlePlaceholder: {
    width: "44%",
    height: 28,
    marginBottom: 4,
  },
  placeholderSection: {
    minHeight: 76,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingVertical: 16,
    gap: 10,
  },
  calendarWeekdays: {
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-around",
  },
  calendarWeekday: {
    borderRadius: 3,
    height: 6,
    width: 18,
  },
  calendarGrid: {
    gap: 10,
    paddingVertical: 6,
  },
  calendarWeek: {
    flexDirection: "row",
    justifyContent: "space-around",
  },
  calendarDay: {
    height: 28,
    width: 28,
  },
  editorCard: {
    minHeight: 150,
  },
  linePlaceholder: {
    height: 13,
    borderRadius: 6,
    width: "84%",
  },
  shortLine: {
    width: "52%",
  },
  offline: {
    paddingTop: 4,
    textAlign: "center",
  },
  notice: {
    gap: 10,
    marginBottom: 10,
  },
  retry: {
    alignSelf: "flex-start",
    minWidth: 120,
  },
  error: {
    gap: 12,
  },
});
