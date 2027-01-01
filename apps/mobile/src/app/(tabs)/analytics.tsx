import { RANGES, rangeLabel, useAnalyticsScope } from "@/lib/use-analytics-scope";
import { NativeText as Text } from "@/components/native-text";
import { analyticsCalendarPresetRange, type AnalyticsSort } from "@openpost/query-catalog";
import {
  analyticsCalendarDate as calendarDate,
  analyticsPickerDate,
} from "@/lib/analytics-date-range";
import DateTimePicker from "@react-native-community/datetimepicker";
import { router } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { getServer } from "@/lib/server";
import {
  AnalyticsCoverage,
  AnalyticsPostResult,
  countLabel,
  metricNumber,
  sentenceCase,
  type AnalyticsPost,
} from "@/components/analytics-results";
import { useRef, useState } from "react";
import { Platform, RefreshControl, ScrollView, StyleSheet, View } from "react-native";

import { AccountBars } from "@/components/analytics/account-bars";
import { AnalyticsPlaceholder } from "@/components/analytics/analytics-placeholder";
import { TrendCard } from "@/components/analytics/trend-card";
import { BottomDrawer } from "@/components/bottom-drawer";
import { PageHeader } from "@/components/page-header";
import { PressableRow, RadioRow, RowGroup } from "@/components/pressable-row";
import { Segments } from "@/components/segments";
import { RoundButton } from "@/components/round-button";
import { useTabBarSpace } from "@/components/tabs/tab-shell";
import { InitialQueryError, QueryNotice } from "@/components/query-state";
import { BodyText, Button, ContentTitle, EmptyState, Screen, SectionHeader } from "@/components/ui";
import { DestinationChooser } from "@/components/destination-chooser";
import type { TrendMetric } from "@/lib/analytics-trend";
import { accountHandle, formatDateTime, platformLabel } from "@/lib/format";
import { useWorkspaceId, useWorkspaceCapabilities } from "@/lib/queries";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

const PERIODS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "Year" },
];
const SORTS = [
  { value: "visibility", label: "Visibility" },
  { value: "engagement", label: "Engagement" },
  { value: "newest", label: "Newest" },
] as const;
const POSTS_STEP = 10;

export default function AnalyticsScreen() {
  const workspaceId = useWorkspaceId();
  return <AnalyticsDashboard key={workspaceId} />;
}

function AnalyticsDashboard() {
  const workspaceId = useWorkspaceId();
  const canRepurpose = useWorkspaceCapabilities()?.can_edit === true;
  const { colors, spacing } = useNativeTheme().manifest;
  const [trend, setTrend] = useState<TrendMetric>("visibility");
  const [sort, setSort] = useState<AnalyticsSort>("visibility");
  const [coverageOpen, setCoverageOpen] = useState(false);
  const [selectedPost, setSelectedPost] = useState<AnalyticsPost | null>(null);
  const [actionError, setActionError] = useState("");
  const [shownPosts, setShownPosts] = useState(POSTS_STEP);
  const scroll = useRef<ScrollView>(null);
  const barSpace = useTabBarSpace();

  const scope = useAnalyticsScope(sort);
  const { query, overview, accountIds, range, selectedAccount } = scope;
  const pullRefresh = usePullRefresh(query);
  const error = query.error instanceof Error ? query.error.message : "Try again.";
  const posts = query.data?.pages.flatMap((page) => page.content ?? []) ?? [];
  const accountWords = selectedAccount
    ? `${platformLabel(selectedAccount.platform)} · ${accountHandle(selectedAccount.username, platformLabel(selectedAccount.platform), selectedAccount.platform)}${selectedAccount.status === "inactive" ? " · Inactive" : ""}`
    : accountIds.length
      ? countLabel(accountIds.length, "account")
      : "All accounts";
  const shownAsPeriod = !range.from && PERIODS.some(({ value }) => value === String(range.days));
  // What the switch and the filter button do not already show.
  const scopeWords = [
    shownAsPeriod ? "" : scope.selectedRangeLabel,
    accountIds.length ? accountWords : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const periodWords =
    shownAsPeriod && range.days === 365
      ? { now: "Last year", before: "Year before" }
      : shownAsPeriod
        ? { now: `Last ${range.days} days`, before: `${range.days} days before` }
        : { now: "This period", before: "Period before" };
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
      <ScrollView
        ref={scroll}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ paddingBottom: spacing.large + barSpace }}
        refreshControl={<RefreshControl {...pullRefresh} tintColor={colors.onSurfaceVariant} />}
      >
        <PageHeader
          title="Analytics"
          actions={
            <RoundButton
              active={accountIds.length > 0}
              icon="filter"
              label="Filter"
              onPress={scope.openMenu}
            />
          }
        />
        <View style={{ gap: 24, paddingHorizontal: spacing.large }}>
          <View style={{ gap: 14 }}>
            <Segments
              values={PERIODS}
              selected={range.from ? "" : String(range.days)}
              onSelect={(days) =>
                scope.applyRange({
                  days: RANGES.find((value) => String(value) === days) ?? 7,
                  from: "",
                  to: "",
                })
              }
            />
            {scopeWords ? <BodyText style={{ marginHorizontal: 6 }}>{scopeWords}</BodyText> : null}
            {!overview && query.isPending ? (
              <AnalyticsPlaceholder offline={query.fetchStatus === "paused"} />
            ) : null}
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
                <TrendCard
                  overview={overview}
                  before={scope.before}
                  labels={periodWords}
                  metric={trend}
                  onMetric={setTrend}
                />
              </>
            ) : null}
          </View>
          {overview ? (
            <>
              <AccountBars
                overview={overview}
                metric={trend}
                onSelect={
                  accountIds.length === 1
                    ? undefined
                    : (id) => {
                        scope.applyAccounts([id]);
                        // The answer is the headline number, which may be off screen.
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
              <View>
                <SectionHeader label="Top posts" />
                <View style={{ marginBottom: 10 }}>
                  <Segments<AnalyticsSort> values={SORTS} selected={sort} onSelect={setSort} />
                </View>
                {posts.length === 0 ? (
                  <EmptyState iconRole="analytics" title="No published posts in this period" />
                ) : (
                  <RowGroup>
                    {posts.slice(0, shownPosts).map((post) => (
                      <AnalyticsPostResult
                        key={post.reference.rendition_id ?? post.reference.external_post_id}
                        post={post}
                        onInspect={setSelectedPost}
                      />
                    ))}
                    {shownPosts < posts.length || query.hasNextPage ? (
                      <PressableRow
                        tone="link"
                        title={query.isFetchingNextPage ? "Loading posts…" : "More posts"}
                        disabled={query.isFetchingNextPage}
                        onPress={() => {
                          const next = shownPosts + POSTS_STEP;
                          setShownPosts(next);
                          if (next > posts.length && query.hasNextPage) void query.fetchNextPage();
                        }}
                      />
                    ) : null}
                  </RowGroup>
                )}
              </View>
              <View>
                <BodyText style={{ marginHorizontal: 6 }}>
                  {overview.last_synced_at
                    ? `Last synced ${formatDateTime(overview.last_synced_at)}`
                    : "Results use saved platform data."}
                </BodyText>
                <Button
                  title="How it’s measured"
                  intent="quiet"
                  style={{ alignSelf: "flex-start", paddingHorizontal: 6 }}
                  onPress={() => setCoverageOpen(true)}
                />
              </View>
            </>
          ) : null}
        </View>
      </ScrollView>
      <BottomDrawer open={scope.menuOpen} onDismiss={scope.closeMenu} title="Filter" compact>
        <RowGroup>
          <PressableRow
            chevron
            title="Accounts"
            detail={accountWords}
            accessibilityHint="Filter analytics by account"
            onPress={scope.openAccountPicker}
          />
          <PressableRow
            chevron
            title="Dates"
            detail={scope.selectedRangeLabel}
            accessibilityHint="Choose the analytics date range"
            onPress={scope.openDateRange}
          />
        </RowGroup>
      </BottomDrawer>
      <AnalyticsDateDrawer scope={scope} />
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
  const { accountPickerOpen, draftAccountIds, socialSets, setDraftAccountIds } = scope;
  if (!accountPickerOpen) return null;
  const allChosen = (scope.accountOptions.data ?? []).every(({ id }) =>
    draftAccountIds.includes(id),
  );
  return (
    <BottomDrawer open title="Accounts" onDismiss={scope.closeAccountPicker}>
      <RowGroup>
        <RadioRow
          title="All accounts"
          selected={draftAccountIds.length === 0 || allChosen}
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
