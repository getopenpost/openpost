import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Linking,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { DitherFill } from "@/components/dither-fill";
import { Figure } from "@/components/figure";
import { NativeText } from "@/components/native-text";
import { NetworkMarks } from "@/components/network-marks";
import { PlatformIcon } from "@/components/platform-icon";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText, Button, Card, Screen } from "@/components/ui";
import { useReduceMotion } from "@/components/use-reduce-motion";
import { openAccountSettings } from "@/lib/account-settings";
import { api, errorMessage } from "@/lib/api/client";
import { goingOut, type GoingOut, type GoingOutRow } from "@/lib/composer/going-out";
import type { SentPost } from "@/lib/composer/use-composer-delivery";
import { dayTitle, formatTime } from "@/lib/format";
import { errorHaptic, selectionHaptic, successHaptic } from "@/lib/haptics";
import { invalidatePublicationData } from "@/lib/query-cache";
import { currentWorkspaceId, publicationOptions } from "@/lib/queries";
import { usePendingAction } from "@/lib/use-pending-action";
import { useNativeTheme } from "@/theme";

const POLL_MS = 2_000;
const RISE = { duration: 280, easing: Easing.out(Easing.cubic) };
/** The dots thin out over this much; below them the colour is whole. */
const SHORE = 210;
/** The colour stops under the headline even when everything is live. */
const FULL = 0.86;

/** A post on its way. Only what the server has stored moves it, and leaving never stops it. */
export function GoingOutScreen({ onDone, post }: { onDone: () => void; post: SentPost }) {
  const queryClient = useQueryClient();
  const [workspaceId] = useState(currentWorkspaceId);
  const scheduled = post.action === "schedule";
  const publication = useQuery({
    ...publicationOptions(queryClient, workspaceId, post.id, "live"),
    refetchInterval: ({ state }) =>
      scheduled || (state.data && goingOut(state.data).settled) ? false : POLL_MS,
  });
  const { spacing } = useNativeTheme().manifest;
  const state = publication.data ? goingOut(publication.data) : null;
  const settled = Boolean(state?.settled);

  // The lists behind this screen still say "publishing" until they are read again.
  useEffect(() => {
    if (!settled || scheduled) return;
    void invalidatePublicationData(queryClient, {
      workspaceId,
      publicationId: post.id,
      activities: ["scheduled", "published", "failed"],
      calendar: true,
    });
  }, [post.id, queryClient, scheduled, settled, workspaceId]);

  const notices = [
    ...post.notices.map((notice) => <BodyText key={notice}>{notice}</BodyText>),
    publication.fetchStatus === "paused" ? (
      <QueryNotice key="offline" offline message="You are offline. This may have moved on." />
    ) : publication.isError && publication.data ? (
      <QueryNotice
        key="error"
        message="Could not check how it is going."
        retry={() => void publication.refetch()}
      />
    ) : null,
  ];

  if (!publication.data || !state)
    return (
      <Screen style={{ gap: spacing.large, padding: spacing.large }}>
        <Button title="Done" intent="ordinary" onPress={onDone} style={styles.done} />
        {publication.isError ? (
          <InitialQueryError
            title="Could not check how it is going"
            message="The post was handed over. It goes out without this screen."
            retry={() => void publication.refetch()}
          />
        ) : (
          <DelayedQueryPlaceholder
            pending
            shape="detail"
            offline={publication.fetchStatus === "paused"}
          />
        )}
      </Screen>
    );

  if (scheduled)
    return (
      <ScheduledView
        at={publication.data.scheduled_at}
        notices={notices}
        onDone={onDone}
        platforms={state.rows.map((row) => row.platform)}
      />
    );
  return (
    <GoingOutView
      key={post.id}
      notices={notices}
      onChanged={() => void publication.refetch()}
      onDone={onDone}
      publicationId={post.id}
      state={state}
      workspaceId={workspaceId}
    />
  );
}

function ScheduledView({
  at,
  notices,
  onDone,
  platforms,
}: {
  at?: string;
  notices: React.ReactNode;
  onDone: () => void;
  platforms: readonly string[];
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  return (
    <Screen style={{ padding: spacing.large }}>
      <ScrollView contentContainerStyle={[styles.scheduled, { gap: spacing.medium }]}>
        <ThemeIcon role="check" size={34} tintColor={colors.status.scheduled} />
        {at ? <Figure value={formatTime(at)} size="large" /> : null}
        <NativeText
          accessibilityRole="header"
          style={[typography.titleMedium, { color: colors.onSurface, textAlign: "center" }]}
        >
          {at ? `Scheduled for ${dayTitle(new Date(at)).replace(/^To/, "to")}` : "Scheduled"}
        </NativeText>
        <NetworkMarks platforms={platforms} size={20} />
        {notices}
      </ScrollView>
      <Button title="Done" intent="focal" onPress={onDone} />
    </Screen>
  );
}

function GoingOutView({
  notices,
  onChanged,
  onDone,
  publicationId,
  state,
  workspaceId,
}: {
  notices: React.ReactNode;
  onChanged: () => void;
  onDone: () => void;
  publicationId: string;
  state: GoingOut;
  workspaceId: string;
}) {
  const { colors, components, spacing, typography } = useNativeTheme().manifest;
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const { pending, run } = usePendingAction();
  const [error, setError] = useState<string | null>(null);
  const { canRetry, headline, live, rows, settled } = state;
  // Two digits have to fit beside the total on the narrowest phone.
  const countSize = live > 9 ? 120 : 180;

  const before = useRef(live);
  useEffect(() => {
    if (live > before.current) void (live === rows.length ? successHaptic() : selectionHaptic());
    before.current = live;
  }, [live, rows.length]);

  async function act(action: () => Promise<void>, fallback: string) {
    await run(async () => {
      setError(null);
      try {
        await action();
        onChanged();
      } catch (cause) {
        setError(cause instanceof Error && cause.message ? cause.message : fallback);
        void errorHaptic();
      }
    });
  }

  async function retry() {
    const { error: problem, response } = await api().POST("/publications/{id}/retry-failed", {
      params: { path: { id: publicationId } },
    });
    if (problem) throw new Error(errorMessage(response, "Could not try again", problem));
  }

  return (
    <View style={{ backgroundColor: colors.background, flex: 1 }}>
      <Tide level={rows.length ? (live / rows.length) * FULL : 0} />
      <View style={[styles.bar, { paddingHorizontal: spacing.large, paddingTop: insets.top + 8 }]}>
        <Button title="Done" intent="ordinary" onPress={onDone} style={styles.done} />
      </View>
      <ScrollView
        contentContainerStyle={{
          gap: spacing.large,
          paddingBottom: insets.bottom + spacing.large,
          paddingHorizontal: spacing.large,
        }}
      >
        <View
          accessible
          accessibilityLabel={`${live} of ${rows.length}. ${headline}`}
          accessibilityLiveRegion="polite"
          style={{ alignItems: "center", paddingTop: spacing.small }}
        >
          <View style={styles.count}>
            {/* Not a Figure: at this size its shrink-to-fit collapses in fonts with tall lines. */}
            <NativeText
              maxFontSizeMultiplier={1.1}
              style={[
                typography.displayLarge,
                {
                  color: colors.onSurface,
                  fontSize: countSize,
                  fontVariant: ["tabular-nums"],
                  letterSpacing: -countSize * 0.04,
                  lineHeight: countSize * 1.12,
                },
              ]}
            >
              {live}
            </NativeText>
            <NativeText
              maxFontSizeMultiplier={1.1}
              style={[
                typography.displayLarge,
                { color: colors.onSurface, fontSize: 44, lineHeight: 54 },
              ]}
            >
              of {rows.length}
            </NativeText>
          </View>
          <NativeText
            style={[typography.titleMedium, { color: colors.onSurface, textAlign: "center" }]}
          >
            {headline}
          </NativeText>
        </View>
        <Card
          style={{
            backgroundColor: colors.background,
            borderWidth: components.card === "flat" || components.card === "lifted" ? 0 : 1,
            paddingVertical: 0,
          }}
        >
          {rows.map((row, index) => (
            <NetworkRow
              key={row.id}
              divided={index > 0}
              row={row}
              stacked={fontScale > 1.35}
              onFix={() =>
                void act(async () => {
                  if (row.fix?.kind === "open") await Linking.openURL(row.fix.url);
                  else await openAccountSettings(row.accountId, workspaceId);
                }, "Could not open it. Try again.")
              }
            />
          ))}
        </Card>
        {error ? <QueryNotice message={error} /> : null}
        {canRetry ? (
          <Button
            title="Try again"
            intent="ordinary"
            loading={pending}
            onPress={() => void act(retry, "Could not try again.")}
          />
        ) : null}
        {settled ? notices : null}
      </ScrollView>
    </View>
  );
}

function NetworkRow({
  divided,
  onFix,
  row,
  stacked,
}: {
  divided: boolean;
  onFix: () => void;
  row: GoingOutRow;
  stacked: boolean;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const { account, fix, name, platform, reason, state } = row;
  const color =
    state === "live"
      ? colors.status.published
      : state === "trouble"
        ? colors.error
        : colors.onSurfaceVariant;
  const word = { live: "Live", sending: "Sending", trouble: "Not live", waiting: "Waiting" }[state];
  return (
    <View
      style={{
        borderTopColor: colors.outline,
        borderTopWidth: divided ? StyleSheet.hairlineWidth : 0,
        gap: 4,
        paddingVertical: 14,
      }}
    >
      <View style={{ flexDirection: stacked ? "column" : "row", gap: spacing.small }}>
        <View style={styles.network}>
          <PlatformIcon platform={platform} size={20} color={colors.onSurface} />
          <NativeText style={[typography.labelLarge, { color: colors.onSurface, flexShrink: 1 }]}>
            {name}
            {account ? (
              <NativeText style={[typography.bodyMedium, { color: colors.onSurfaceVariant }]}>
                {`  ${account}`}
              </NativeText>
            ) : null}
          </NativeText>
        </View>
        {fix ? (
          <NativeText
            accessibilityRole="button"
            accessibilityLabel={fix.kind === "reconnect" ? `Reconnect ${name}` : `Open ${name}`}
            onPress={onFix}
            suppressHighlighting
            style={[
              typography.labelLarge,
              { color: colors.error, paddingVertical: 2, textDecorationLine: "underline" },
            ]}
          >
            {fix.kind === "reconnect" ? "Reconnect" : `Open ${name}`}
          </NativeText>
        ) : (
          <View style={styles.status}>
            {state === "live" ? (
              <ThemeIcon role="check" size={17} tintColor={color} />
            ) : state === "sending" ? (
              <ActivityIndicator size="small" color={color} />
            ) : null}
            <NativeText style={[typography.labelLarge, { color }]}>{word}</NativeText>
          </View>
        )}
      </View>
      {reason ? <BodyText selectable>{reason}</BodyText> : null}
    </View>
  );
}

/** The accent colour standing as high as the share of networks that confirmed. */
function Tide({ level }: { level: number }) {
  const { colors } = useNativeTheme().manifest;
  const { height } = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const offset = height - (height + SHORE) * level;
  const top = useSharedValue(reduceMotion ? offset : height);
  useEffect(() => {
    top.set(reduceMotion ? offset : withTiming(offset, RISE));
  }, [offset, reduceMotion, top]);
  const rise = useAnimatedStyle(() => ({ transform: [{ translateY: top.get() }] }));
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { overflow: "hidden" }]}>
      <Animated.View style={[styles.tide, { height: height + SHORE, opacity: 0.62 }, rise]}>
        <View style={{ height: SHORE }}>
          <DitherFill color={colors.primary} direction="down" />
        </View>
        <View style={{ backgroundColor: colors.primary, flex: 1 }} />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", justifyContent: "flex-end", paddingBottom: 8 },
  count: { alignItems: "baseline", flexDirection: "row", gap: 10, maxWidth: "100%" },
  done: { alignSelf: "flex-end" },
  network: { alignItems: "center", flex: 1, flexDirection: "row", gap: 14 },
  scheduled: { alignItems: "center", flexGrow: 1, justifyContent: "center" },
  status: { alignItems: "center", flexDirection: "row", gap: 6 },
  tide: { end: 0, position: "absolute", start: 0, top: 0 },
});
