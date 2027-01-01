import { RANGES, rangeLabel, useAnalyticsScope } from "@/lib/use-analytics-scope";
import { NativeText as Text } from "@/components/native-text";
import {
  analyticsCalendarPresetRange,
  type AnalyticsSort,
  type AnalyticsOverview,
} from "@openpost/query-catalog";
import {
  analyticsCalendarDate as calendarDate,
  analyticsPickerDate,
} from "@/lib/analytics-date-range";
import DateTimePicker from "@react-native-community/datetimepicker";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { getServer } from "@/lib/server";
import {
  AnalyticsAccountPerformance,
  AnalyticsCoverage,
  AnalyticsPostResult,
  countLabel,
  metricNumber,
  sentenceCase,
  type AnalyticsPost,
} from "@/components/analytics-results";
import { useRef, useState } from "react";
import {
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";

import { BottomDrawer } from "@/components/bottom-drawer";
import { DailyBars } from "@/components/daily-bars";
import { DitherPressable } from "@/components/dither-pressable";
import { PressableRow, PressableSurface, RadioRow, RowGroup } from "@/components/pressable-row";
import { Segments } from "@/components/segments";
import { ThemeIcon } from "@/components/theme-icon";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { BodyText, Button, ContentTitle, EmptyState, Screen } from "@/components/ui";
import { DestinationChooser } from "@/components/destination-chooser";
import { accountHandle, formatDateTime, platformLabel } from "@/lib/format";
import { useWorkspaceId, useWorkspaceCapabilities } from "@/lib/queries";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

export default function AnalyticsScreen() {
  const workspaceId = useWorkspaceId();
  return <AnalyticsDashboard key={workspaceId} />;
}

function AnalyticsDashboard() {
  const workspaceId = useWorkspaceId();
  const canRepurpose = useWorkspaceCapabilities()?.can_edit === true;
  const { colors, spacing } = useNativeTheme().manifest;
  const [trend, setTrend] = useState<Trend>("visibility");
  const [sort, setSort] = useState<AnalyticsSort>("visibility");
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [selectedPost, setSelectedPost] = useState<AnalyticsPost | null>(null);
  const [actionError, setActionError] = useState("");
  const scroll = useRef<ScrollView>(null);

  const scope = useAnalyticsScope(sort);
  const { query, overview, accountIds, range, selectedAccount } = scope;
  const pullRefresh = usePullRefresh(query);
  const error = query.error instanceof Error ? query.error.message : "Try again.";
  function openPost(reference: AnalyticsPost["reference"]) {
    if (reference.publication_id)
      router.push({
        pathname: "/publications/[id]",
        params: { id: reference.publication_id },
      });
  }
  async function openWeb(path: string, params: Record<string, string>) {
    const server = getServer();
    if (!server) return;
    const url = new URL(path, server.baseUrl);
    for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
    try {
      await WebBrowser.openBrowserAsync(url.toString());
    } catch {
      setActionError("Could not open the web app. Try again.");
    }
  }
  const repurpose = (reference: AnalyticsPost["reference"]) =>
    void openWeb("/analytics", {
      repurpose_type: reference.type,
      repurpose_publication_id: reference.publication_id ?? "",
      repurpose_rendition_id: reference.rendition_id ?? "",
      workspace: workspaceId ?? "",
      days: String(range.days),
      from: range.from,
      to: range.to,
    });
  return (
    <Screen safeTop={false}>
      <View
        style={{
          paddingHorizontal: spacing.large,
          flexDirection: "row",
          flexWrap: "wrap",
          columnGap: spacing.extraLarge,
        }}
      >
        <FilterButton
          label={scope.selectedRangeLabel}
          hint="Choose the analytics date range"
          onPress={scope.openDateRange}
        />
        <FilterButton
          label={
            selectedAccount
              ? `${platformLabel(selectedAccount.platform)} · ${accountHandle(selectedAccount.username, platformLabel(selectedAccount.platform), selectedAccount.platform)}${selectedAccount.status === "inactive" ? " · Inactive" : ""}`
              : accountIds.length
                ? countLabel(accountIds.length, "account")
                : "All accounts"
          }
          hint="Filter analytics by account"
          onPress={scope.openAccountPicker}
        />
      </View>
      <AnalyticsDateDrawer scope={scope} />
      <ScrollView
        ref={scroll}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge,
          gap: spacing.extraLarge,
        }}
        refreshControl={<RefreshControl {...pullRefresh} tintColor={colors.onSurfaceVariant} />}
      >
        <DelayedQueryPlaceholder
          pending={!overview && query.isPending}
          shape="list"
          offline={query.fetchStatus === "paused"}
        />
        {query.isError ? (
          overview ? (
            <QueryNotice
              message="Could not refresh analytics. Saved results remain visible."
              retry={() => void query.refetch()}
            />
          ) : (
            <InitialQueryError
              title="Could not load analytics"
              message={error}
              retry={() => void query.refetch()}
            />
          )
        ) : null}
        {overview && query.fetchStatus === "paused" ? (
          <QueryNotice message="You are offline. Saved results remain visible." offline />
        ) : null}
        {overview ? (
          <>
            {actionError ? <BodyText accessibilityRole="alert">{actionError}</BodyText> : null}
            {overview.performance?.some((account) => account.platform === "youtube") ? (
              <BodyText>
                YouTube reports figures for each channel and video. OpenPost excludes them from
                totals, trends and rankings.
              </BodyText>
            ) : null}
            <AnalyticsTrends
              overview={overview}
              trend={trend}
              onSelect={setTrend}
              onDetails={() => setCoverageOpen(true)}
              accountCount={accountIds.length || (overview.accounts?.length ?? 0)}
            />
            <AnalyticsAccountPerformance
              overview={overview}
              metric={trend}
              onSelect={
                accountIds.length === 1
                  ? undefined
                  : (id) => {
                      scope.applyAccounts([id]);
                      // The answer is the headline numbers, which may be off screen.
                      scroll.current?.scrollTo({ y: 0, animated: false });
                    }
              }
            />
            <RowGroup>
              <PressableRow
                chevron
                title="Link clicks"
                accessibilityHint="See clicks on your tracked links"
                onPress={() => router.push("/links")}
              />
            </RowGroup>
            <View style={{ gap: spacing.small }}>
              <ContentTitle>Top posts</ContentTitle>
              <Segments<AnalyticsSort>
                variant="underline"
                values={[
                  { value: "visibility", label: "Visibility" },
                  { value: "engagement", label: "Engagement" },
                  { value: "newest", label: "Newest" },
                ]}
                selected={sort}
                onSelect={setSort}
              />
              {(overview.highlights ?? []).map((post) => (
                <AnalyticsPostResult
                  key={post.reference.rendition_id ?? post.reference.external_post_id}
                  post={post}
                  onInspect={setSelectedPost}
                />
              ))}
              {!overview.highlights?.length ? (
                <BodyText>No measured post results in this period.</BodyText>
              ) : null}
            </View>
            <View style={{ gap: spacing.small }}>
              <ContentTitle>All results</ContentTitle>
              {(overview.content?.length ?? 0) === 0 ? (
                <EmptyState iconRole="analytics" title="No published posts in this period" />
              ) : (
                query.data?.pages
                  .flatMap((page) => page.content ?? [])
                  .map((post) => (
                    <AnalyticsPostResult
                      key={post.reference.rendition_id ?? post.reference.external_post_id}
                      post={post}
                      onInspect={setSelectedPost}
                    />
                  ))
              )}
            </View>
            {query.hasNextPage ? (
              <Button
                title={query.isFetchingNextPage ? "Loading posts…" : "More posts"}
                disabled={query.isFetchingNextPage}
                onPress={() => void query.fetchNextPage()}
              />
            ) : null}
            {overview.last_synced_at ? (
              <BodyText>Last synced {formatDateTime(overview.last_synced_at)}</BodyText>
            ) : (
              <BodyText>Results use saved platform data.</BodyText>
            )}
          </>
        ) : null}
      </ScrollView>
      <BottomDrawer
        open={coverageOpen}
        onDismiss={() => setCoverageOpen(false)}
        title="How it’s measured"
        compact
      >
        {overview ? <AnalyticsCoverage overview={overview} /> : null}
      </BottomDrawer>
      <BottomDrawer
        open={Boolean(selectedPost)}
        onDismiss={() => setSelectedPost(null)}
        title="Post results"
        compact
      >
        {selectedPost ? (
          <View style={{ gap: spacing.medium }}>
            <ContentTitle>
              {selectedPost.title || selectedPost.excerpt || "Untitled post"}
            </ContentTitle>
            <BodyText>
              {platformLabel(selectedPost.platform)} · {selectedPost.username}
            </BodyText>
            <View>
              {Object.entries(selectedPost.metrics).map(([metric, value]) => {
                const unit = selectedPost.metric_metadata?.[metric]?.unit;
                return (
                  <ResultLine
                    key={metric}
                    label={sentenceCase(metric)}
                    value={`${metricNumber(value)}${unit && unit !== "count" ? ` ${unit.replaceAll("_", " ")}` : ""}`}
                  />
                );
              })}
            </View>
            {!Object.keys(selectedPost.metrics).length ? (
              <BodyText>No platform measurements for this variant.</BodyText>
            ) : null}
            {selectedPost.error_message ? <BodyText>{selectedPost.error_message}</BodyText> : null}
            {selectedPost.reference.publication_id ? (
              <Button
                title="Open post"
                intent="ordinary"
                onPress={() => {
                  setSelectedPost(null);
                  openPost(selectedPost.reference);
                }}
              />
            ) : null}
            {canRepurpose && selectedPost.reference.type === "openpost" ? (
              <Button
                title="Repurpose in web app"
                intent="ordinary"
                onPress={() => repurpose(selectedPost.reference)}
              />
            ) : null}
            {selectedPost.external_url ? (
              <Button
                title="View original"
                intent="quiet"
                onPress={() => {
                  if (selectedPost.external_url)
                    void WebBrowser.openBrowserAsync(selectedPost.external_url).catch(() =>
                      setActionError("Could not open the original post."),
                    );
                }}
              />
            ) : null}
          </View>
        ) : null}
      </BottomDrawer>
      <AnalyticsAccountDrawer scope={scope} />
    </Screen>
  );
}

type AnalyticsScope = ReturnType<typeof useAnalyticsScope>;

function AnalyticsDateDrawer({ scope }: { scope: AnalyticsScope }) {
  const { spacing } = useNativeTheme().manifest;
  const {
    rangeOpen,
    custom,
    setCustom,
    draftFrom,
    setDraftFrom,
    draftTo,
    setDraftTo,
    picking,
    setPicking,
    validRange,
  } = scope;
  return (
    <BottomDrawer open={rangeOpen} onDismiss={scope.closeDateRange} title="Date range" compact>
      <View style={{ gap: spacing.medium }}>
        {!custom ? (
          <RowGroup accessibilityLabel="Date range" accessibilityRole="radiogroup">
            {RANGES.map((range) => (
              <RadioRow
                key={range}
                title={rangeLabel(range)}
                selected={!scope.range.from && scope.range.days === range}
                onPress={() => scope.applyRange({ days: range, from: "", to: "" })}
              />
            ))}
            {(["month_to_date", "last_month"] as const).map((preset) => {
              const range = analyticsCalendarPresetRange(preset);
              return (
                <RadioRow
                  key={preset}
                  title={preset === "month_to_date" ? "Month to date" : "Last month"}
                  selected={scope.range.from === range.from && scope.range.to === range.to}
                  onPress={() => scope.applyRange(range)}
                />
              );
            })}
            <PressableRow
              chevron
              title="Custom range"
              onPress={() => {
                setCustom(true);
                setPicking(null);
              }}
            />
          </RowGroup>
        ) : null}
        {custom ? (
          <>
            <BodyText>Both days are included, in UTC.</BodyText>
            <Button
              title={`From: ${draftFrom}`}
              intent="ordinary"
              onPress={() => setPicking("from")}
            />
            <Button title={`To: ${draftTo}`} intent="ordinary" onPress={() => setPicking("to")} />
            {picking ? (
              <DateTimePicker
                mode="date"
                display={Platform.OS === "ios" ? "spinner" : "default"}
                value={analyticsPickerDate(picking === "from" ? draftFrom : draftTo)}
                timeZoneName="UTC"
                maximumDate={new Date(`${calendarDate(new Date())}T23:59:59.999Z`)}
                onChange={(event, date) => {
                  if (Platform.OS !== "ios") setPicking(null);
                  if (event.type === "set" && date) {
                    if (picking === "from") setDraftFrom(calendarDate(date));
                    else setDraftTo(calendarDate(date));
                  }
                }}
              />
            ) : null}
            {!validRange ? (
              <BodyText>Choose an end date on or after the start date.</BodyText>
            ) : null}
            {picking && Platform.OS === "ios" ? (
              <Button title="Done" intent="ordinary" onPress={() => setPicking(null)} />
            ) : null}
            <Button
              title="Apply"
              disabled={!validRange}
              onPress={() => scope.applyRange({ days: 30, from: draftFrom, to: draftTo })}
            />
            <Button
              title="Back to presets"
              intent="quiet"
              onPress={() => {
                setCustom(false);
                setPicking(null);
              }}
            />
          </>
        ) : null}
      </View>
    </BottomDrawer>
  );
}

function AnalyticsAccountDrawer({ scope }: { scope: AnalyticsScope }) {
  const { accountPickerOpen, accountIds, draftAccountIds, socialSets, setDraftAccountIds } = scope;
  if (!accountPickerOpen) return null;
  return (
    <BottomDrawer open title="Accounts" onDismiss={scope.closeAccountPicker}>
      <RowGroup>
        <RadioRow
          title="All accounts"
          selected={accountIds.length === 0}
          onPress={() => scope.applyAccounts([])}
        />
      </RowGroup>
      <DestinationChooser
        accounts={scope.accountOptions}
        socialSets={socialSets}
        selectedIds={draftAccountIds}
        activeSetId=""
        onApplySet={(_id, ids) => setDraftAccountIds(ids)}
        onToggle={scope.toggleDraftAccount}
        onConfirm={() => scope.applyAccounts(draftAccountIds)}
      />
    </BottomDrawer>
  );
}

const metrics = ["visibility", "engagement", "followers"] as const;
type Trend = (typeof metrics)[number];

function AnalyticsTrends({
  overview,
  trend,
  onSelect,
  onDetails,
  accountCount,
}: {
  overview: AnalyticsOverview;
  trend: Trend;
  onSelect: (trend: Trend) => void;
  onDetails: () => void;
  accountCount: number;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const measured = overview.summary[trend]?.measured ?? 0;
  const coverage =
    trend === "followers"
      ? countLabel(accountCount, "account")
      : countLabel(overview.content_total, "variant");
  return (
    <View style={{ gap: spacing.medium }}>
      <MetricTabs overview={overview} selected={trend} onSelect={onSelect} />
      <TrendChart
        points={overview.trends[trend] ?? []}
        metric={trend}
        measured={measured > 0}
        delta={trend === "followers" ? overview.summary.followers?.delta : null}
      />
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          columnGap: spacing.small,
        }}
      >
        <Text
          accessibilityLiveRegion="polite"
          style={[typography.labelMedium, { color: colors.onSurfaceVariant, flexShrink: 1 }]}
        >
          {countLabel(overview.publication_total, "post", metricNumber)} · {measured} of {coverage}{" "}
          measured
        </Text>
        <DitherPressable
          radius={0}
          focusColor={colors.focus}
          accessibilityRole="button"
          accessibilityLabel="Measurement details"
          onPress={onDetails}
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          <Text
            style={[
              typography.labelMedium,
              { color: colors.onSurfaceVariant, textDecorationLine: "underline" },
            ]}
          >
            How it’s measured
          </Text>
        </DitherPressable>
      </View>
    </View>
  );
}

/** The headline numbers. Each one picks the chart and the account column below. */
function MetricTabs({
  overview,
  selected,
  onSelect,
}: {
  overview: AnalyticsOverview;
  selected: Trend;
  onSelect: (trend: Trend) => void;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const { width, fontScale } = useWindowDimensions();
  const stacked =
    (width - spacing.large * 2) / metrics.length < typography.labelLarge.fontSize * fontScale * 7.5;
  return (
    <View
      accessibilityRole="tablist"
      style={{ flexDirection: stacked ? "column" : "row", gap: stacked ? 0 : spacing.medium }}
    >
      {metrics.map((metric) => {
        const summary = overview.summary[metric];
        const active = metric === selected;
        const value = summary?.measured ? metricNumber(summary.value) : "–";
        return (
          <PressableSurface
            key={metric}
            haptic={active ? "none" : "selection"}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={sentenceCase(metric)}
            accessibilityHint="Show daily changes"
            accessibilityValue={{ text: summary?.measured ? value : "No data" }}
            onPress={() => onSelect(metric)}
            containerStyle={{
              flex: stacked ? undefined : 1,
              borderBottomWidth: 2,
              borderBottomColor: active ? colors.primary : colors.outlineVariant,
            }}
            style={{
              flexDirection: stacked ? "row" : "column",
              justifyContent: "space-between",
              alignItems: stacked ? "center" : "flex-start",
              flexWrap: stacked ? "wrap" : "nowrap",
              gap: spacing.extraSmall,
              paddingVertical: spacing.small,
            }}
          >
            <Text
              style={[
                typography.labelLarge,
                { color: active ? colors.onSurface : colors.onSurfaceVariant },
              ]}
            >
              {sentenceCase(metric)}
            </Text>
            <Text
              style={[
                stacked ? typography.titleMedium : typography.headlineLarge,
                {
                  color: active ? colors.onSurface : colors.onSurfaceVariant,
                  fontVariant: ["tabular-nums"],
                },
              ]}
            >
              {value}
            </Text>
          </PressableSurface>
        );
      })}
    </View>
  );
}

function FilterButton({
  label,
  hint,
  onPress,
}: {
  label: string;
  hint: string;
  onPress: () => void;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  return (
    <PressableSurface
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      onPress={onPress}
      containerStyle={{ maxWidth: "100%" }}
      style={{ flexDirection: "row", alignItems: "center", gap: spacing.small }}
    >
      <Text
        numberOfLines={1}
        style={[typography.labelLarge, { color: colors.onSurface, flexShrink: 1 }]}
      >
        {label}
      </Text>
      <View style={{ transform: [{ rotate: "90deg" }] }}>
        <ThemeIcon role="disclosure" size={14} tintColor={colors.onSurfaceVariant} />
      </View>
    </PressableSurface>
  );
}

function ResultLine({ label, value }: { label: string; value: string }) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  return (
    <View
      accessible
      accessibilityLabel={`${label}, ${value}`}
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        justifyContent: "space-between",
        gap: spacing.small,
        paddingVertical: spacing.small,
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.outlineVariant,
      }}
    >
      <BodyText>{label}</BodyText>
      <Text
        style={[typography.labelLarge, { color: colors.onSurface, fontVariant: ["tabular-nums"] }]}
      >
        {value}
      </Text>
    </View>
  );
}

function TrendChart({
  points,
  measured,
  metric,
  delta,
}: {
  delta?: number | null;
  metric: Trend;
  points: NonNullable<AnalyticsOverview["trends"]["visibility"]>;
  measured: boolean;
}) {
  const { spacing } = useNativeTheme().manifest;
  const change = delta == null ? "" : `${delta > 0 ? "+" : ""}${metricNumber(delta)}`;
  if (!measured || !points.length)
    return (
      <BodyText>
        {delta != null && measured
          ? `${change} ${Math.abs(delta) === 1 ? "follower" : "followers"} overall. `
          : ""}
        No daily {metric === "followers" ? "follower" : metric} data in this period.
      </BodyText>
    );
  return (
    <View style={{ gap: spacing.small }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
        }}
      >
        <BodyText>
          {metric === "followers" ? "Daily follower change" : `Daily change in ${metric}`}
        </BodyText>
        {change ? <BodyText>{change} overall</BodyText> : null}
      </View>
      <DailyBars points={points} label={metric} />
    </View>
  );
}
