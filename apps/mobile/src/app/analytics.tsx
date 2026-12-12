import { RANGES, rangeLabel, useAnalyticsScope } from "@/lib/use-analytics-scope";
import { NativeText as Text } from "@/components/native-text";
import {
  analyticsCalendarPresetRange,
  type AnalyticsSort,
  type AnalyticsOverview,
} from "@openpost/query-catalog";
import { gradientSvg } from "@openpost/dither/paint";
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
  type AnalyticsPost,
} from "@/components/analytics-results";
import { useState } from "react";
import { Platform, RefreshControl, ScrollView, useWindowDimensions, View } from "react-native";
import { SvgXml } from "react-native-svg";

import { BottomDrawer } from "@/components/bottom-drawer";
import { trendBars } from "@/lib/analytics-chart";
import { DitherPressable } from "@/components/dither-pressable";
import { Segments } from "@/components/segments";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { BodyText, Button, ContentTitle, EmptyState, Screen } from "@/components/ui";
import { DestinationChooser } from "@/components/destination-chooser";
import { accountHandle, platformLabel } from "@/lib/format";
import { useWorkspaceId, useWorkspaceCapabilities } from "@/lib/queries";
import { useNativeTheme } from "@/theme";

export default function AnalyticsScreen() {
  const workspaceId = useWorkspaceId();
  return <AnalyticsDashboard key={workspaceId} />;
}

function AnalyticsDashboard() {
  const workspaceId = useWorkspaceId();
  const canRepurpose = useWorkspaceCapabilities()?.can_edit === true;
  const { colors, spacing } = useNativeTheme().manifest;
  const { width, fontScale } = useWindowDimensions();
  const [trend, setTrend] = useState<Trend>("visibility");
  const [sort, setSort] = useState<AnalyticsSort>("visibility");
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [selectedPost, setSelectedPost] = useState<AnalyticsPost | null>(null);
  const [actionError, setActionError] = useState("");

  const scope = useAnalyticsScope(sort);
  const { query, overview, accountIds, range, selectedAccount } = scope;
  const compact = width / fontScale < 310 || Boolean(range.from || selectedAccount);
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
    <Screen>
      <View
        style={{
          paddingHorizontal: spacing.large,
          flexDirection: "row",
          flexWrap: "wrap",
          gap: spacing.small,
          paddingBottom: spacing.small,
        }}
      >
        <Button
          style={{
            flex: compact ? undefined : 1,
            width: compact ? "100%" : undefined,
            paddingHorizontal: spacing.small,
          }}
          title={scope.selectedRangeLabel}
          intent="quiet"
          icon="calendar"
          accessibilityHint="Choose the analytics date range"
          onPress={scope.openDateRange}
        />
        <Button
          style={{
            flex: compact ? undefined : 1.4,
            width: compact ? "100%" : undefined,
            paddingHorizontal: spacing.small,
          }}
          icon="account"
          title={
            selectedAccount
              ? `${platformLabel(selectedAccount.platform)} · ${accountHandle(selectedAccount.username, platformLabel(selectedAccount.platform), selectedAccount.platform)}${selectedAccount.status === "inactive" ? " · Inactive" : ""}`
              : accountIds.length
                ? `${accountIds.length} accounts`
                : "All accounts"
          }
          intent="quiet"
          onPress={scope.openAccountPicker}
          accessibilityHint="Filter analytics by account"
        />
      </View>
      <AnalyticsDateDrawer scope={scope} />
      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.large,
          gap: spacing.large,
        }}
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => void query.refetch()}
            tintColor={colors.onSurfaceVariant}
          />
        }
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
            <AnalyticsTrends
              overview={overview}
              trend={trend}
              onSelect={setTrend}
              onDetails={() => setCoverageOpen(true)}
              accountCount={accountIds.length || (overview.accounts?.length ?? 0)}
            />
            <AnalyticsAccountPerformance
              overview={overview}
              onSelect={(id) => scope.applyAccounts([id])}
            />
            <View style={{ gap: spacing.small }}>
              <ContentTitle>Top posts</ContentTitle>
              <Segments<AnalyticsSort>
                values={[
                  { value: "visibility", label: "Visibility" },
                  { value: "engagement", label: "Engagement" },
                  { value: "newest", label: "Newest" },
                ]}
                selected={sort}
                onSelect={setSort}
              />
              {(overview.highlights ?? []).map((post, index) => (
                <AnalyticsPostResult
                  key={post.reference.rendition_id}
                  post={post}
                  rank={index + 1}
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
                      key={post.reference.rendition_id}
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
              <BodyText>
                Last synced {new Date(overview.last_synced_at).toLocaleString("en")}
              </BodyText>
            ) : (
              <BodyText>Results use saved platform data.</BodyText>
            )}
          </>
        ) : null}
      </ScrollView>
      <BottomDrawer
        open={coverageOpen}
        onDismiss={() => setCoverageOpen(false)}
        title="How metrics are measured"
      >
        {overview ? (
          <View style={{ padding: spacing.large }}>
            <AnalyticsCoverage overview={overview} />
          </View>
        ) : null}
      </BottomDrawer>
      <BottomDrawer
        open={Boolean(selectedPost)}
        onDismiss={() => setSelectedPost(null)}
        title="Post results"
      >
        {selectedPost ? (
          <View style={{ padding: spacing.large, gap: spacing.medium }}>
            <ContentTitle>
              {selectedPost.title || selectedPost.excerpt || "Untitled post"}
            </ContentTitle>
            <BodyText>
              {platformLabel(selectedPost.platform)} · {selectedPost.username}
            </BodyText>
            {Object.entries(selectedPost.metrics).map(([metric, value]) => (
              <BodyText key={metric}>
                {metric.replaceAll("_", " ")}: {metricNumber(value)}
                {selectedPost.metric_metadata?.[metric]?.unit &&
                selectedPost.metric_metadata?.[metric].unit !== "count"
                  ? ` ${selectedPost.metric_metadata?.[metric].unit.replaceAll("_", " ")}`
                  : ""}
              </BodyText>
            ))}
            {!Object.keys(selectedPost.metrics).length ? (
              <BodyText>No platform measurements for this variant.</BodyText>
            ) : null}
            {selectedPost.error_message ? <BodyText>{selectedPost.error_message}</BodyText> : null}
            <Button
              title="Open post"
              intent="ordinary"
              onPress={() => {
                setSelectedPost(null);
                openPost(selectedPost.reference);
              }}
            />
            {canRepurpose ? (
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
    <BottomDrawer open={rangeOpen} onDismiss={scope.closeDateRange} title="Date range">
      <View style={{ gap: spacing.medium, padding: spacing.large }}>
        {!custom
          ? (["month_to_date", "last_month"] as const).map((preset) => (
              <Button
                key={preset}
                title={preset === "month_to_date" ? "Month to date" : "Last month"}
                intent="ordinary"
                onPress={() => scope.applyRange(analyticsCalendarPresetRange(preset))}
              />
            ))
          : null}
        {!custom &&
          RANGES.map((range) => (
            <Button
              key={range}
              title={rangeLabel(range)}
              intent={!scope.range.from && scope.range.days === range ? "primary" : "ordinary"}
              accessibilityState={{
                selected: !scope.range.from && scope.range.days === range,
              }}
              onPress={() => scope.applyRange({ days: range, from: "", to: "" })}
            />
          ))}
        <Button
          title={custom ? "Back to presets" : "Custom range"}
          intent="ordinary"
          onPress={() => {
            setCustom(!custom);
            setPicking(null);
          }}
        />
        {custom ? (
          <>
            <BodyText>Choose inclusive dates in UTC.</BodyText>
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
      <Button
        title="All accounts"
        intent={accountIds.length ? "ordinary" : "primary"}
        accessibilityState={{ selected: accountIds.length === 0 }}
        onPress={() => scope.applyAccounts([])}
      />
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
  const { width, fontScale } = useWindowDimensions();
  const stacked =
    (width - spacing.large * 2) / metrics.length < typography.labelLarge.fontSize * fontScale * 7.5;
  const delta = overview.summary.followers?.delta;
  const change = delta == null ? "" : `${delta > 0 ? "+" : ""}${metricNumber(delta)}`;
  const measured = overview.summary[trend]?.measured ?? 0;
  const coverage =
    trend === "followers"
      ? countLabel(accountCount, "account")
      : countLabel(overview.content_total, "variant");
  return (
    <View style={{ gap: spacing.small }}>
      <View
        style={{
          flexDirection: "row",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: spacing.small,
        }}
      >
        <ContentTitle>Trends</ContentTitle>
        <BodyText style={{ flexShrink: 1 }}>
          {countLabel(overview.publication_total, "post", metricNumber)} ·{" "}
          {countLabel(overview.summary.published, "published variant")}
        </BodyText>
      </View>
      <View accessibilityRole="tablist" style={{ flexDirection: stacked ? "column" : "row" }}>
        {metrics.map((metric) => {
          const selected = metric === trend;
          const label = metric[0].toUpperCase() + metric.slice(1);
          const summary = overview.summary[metric];
          const value = summary?.measured ? metricNumber(summary.value) : undefined;
          return (
            <DitherPressable
              key={metric}
              radius={0}
              focusColor={colors.focus}
              accessibilityRole="tab"
              accessibilityState={{ selected }}
              accessibilityLabel={label}
              accessibilityValue={{ text: value ?? "No data" }}
              accessibilityHint="Show daily changes"
              onPress={() => onSelect(metric)}
              style={({ pressed }) => ({
                flex: stacked ? undefined : 1,
                flexDirection: stacked ? "row" : "column",
                justifyContent: stacked ? "space-between" : "center",
                paddingHorizontal: stacked ? spacing.small : 0,
                alignItems: "center",
                flexWrap: stacked ? "wrap" : "nowrap",
                paddingVertical: spacing.small,
                gap: spacing.extraSmall,
                minHeight: 48,
                borderBottomWidth: 2,
                borderBottomColor: selected ? colors.primary : colors.outlineVariant,
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <Text
                style={[
                  typography.labelLarge,
                  { color: selected ? colors.onSurface : colors.onSurfaceVariant },
                ]}
              >
                {label}
              </Text>
              <Text
                style={[
                  stacked ? typography.titleMedium : typography.headlineLarge,
                  { color: colors.onSurface, fontVariant: ["tabular-nums"] },
                ]}
              >
                {value ?? "–"}
              </Text>
            </DitherPressable>
          );
        })}
      </View>
      <TrendChart
        points={overview.trends[trend] ?? []}
        metric={trend}
        measured={measured > 0}
        change={trend === "followers" ? change : ""}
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
          {measured} of {coverage} measured
        </Text>
        <DitherPressable
          radius={0}
          focusColor={colors.focus}
          accessibilityRole="button"
          accessibilityLabel="Measurement details"
          onPress={onDetails}
          style={{ minHeight: 48, justifyContent: "center" }}
        >
          <Text style={[typography.labelLarge, { color: colors.primary }]}>How it’s measured</Text>
        </DitherPressable>
      </View>
    </View>
  );
}

const trendDate = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function TrendChart({
  points,
  measured,
  metric,
  change,
}: {
  change: string;
  metric: Trend;
  points: NonNullable<AnalyticsOverview["trends"]["visibility"]>;
  measured: boolean;
}) {
  const { colors, typography, spacing, decoration } = useNativeTheme().manifest;
  const [chartWidth, setChartWidth] = useState(0);
  const chartHeight = 144;
  if (!measured || !points.length)
    return (
      <BodyText>
        {change && measured ? `${change} followers overall. ` : ""}No daily {metric} data in this
        period.
      </BodyText>
    );
  const values = points.map((point) => point.value);
  const maximum = Math.max(0, ...values);
  const minimum = Math.min(0, ...values);
  const chart = trendBars(values, chartWidth, chartHeight);
  const strip = gradientSvg({
    length: chartHeight,
    kind: "button",
    ink: colors.onSurface,
  });
  const chartColor = decoration.celebration[0];
  const bars = chart.bars
    .map(
      (bar) =>
        `<rect x="${bar.x}" y="${bar.y}" width="${bar.width}" height="${bar.height}" rx="1.5" fill="${chartColor}"/><rect x="${bar.x}" y="${bar.y}" width="${bar.width}" height="${bar.height}" rx="1.5" fill="url(#bars)" opacity="0.16"/>`,
    )
    .join("");
  const xml = `<svg xmlns="http://www.w3.org/2000/svg" width="${chartWidth}" height="${chartHeight}"><defs><pattern id="bars" width="8" height="${chartHeight}" patternUnits="userSpaceOnUse">${strip}</pattern></defs>${bars}<line x1="0" y1="${chart.baseline}" x2="${chartWidth}" y2="${chart.baseline}" stroke="${colors.outlineVariant}"/></svg>`;
  return (
    <View style={{ gap: spacing.small, paddingTop: spacing.small }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
        }}
      >
        <ContentTitle>
          {metric === "followers" ? "Daily follower change" : `Daily change in ${metric}`}
        </ContentTitle>
        {change ? <BodyText>{change} overall</BodyText> : null}
      </View>
      <View
        onLayout={(event) => setChartWidth(event.nativeEvent.layout.width)}
        accessible
        accessibilityRole="image"
        accessibilityLabel={`${metric} by day. ${points.map((point) => `${point.date}: ${point.value}`).join(". ")}`}
      >
        <Text style={[typography.labelMedium, { color: colors.onSurfaceVariant }]}>
          {metricNumber(maximum)}
        </Text>
        {chartWidth ? (
          <SvgXml xml={xml} width="100%" height={chartHeight} />
        ) : (
          <View style={{ height: chartHeight }} />
        )}
        {minimum < 0 ? (
          <Text style={[typography.labelMedium, { color: colors.onSurfaceVariant }]}>
            {metricNumber(minimum)}
          </Text>
        ) : null}
        <View
          style={{
            flexDirection: "row",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: spacing.small,
            paddingTop: spacing.small,
          }}
        >
          <Text style={[typography.labelMedium, { color: colors.onSurfaceVariant }]}>
            {trendDate.format(analyticsPickerDate(points[0].date))}
          </Text>
          {points.length > 1 ? (
            <Text style={[typography.labelMedium, { color: colors.onSurfaceVariant }]}>
              {trendDate.format(analyticsPickerDate(points[points.length - 1].date))}
            </Text>
          ) : null}
        </View>
      </View>
    </View>
  );
}
