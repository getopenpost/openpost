import { PressableSurface } from "@/components/pressable-row";
import type { TrackedLinkReport } from "@openpost/query-catalog";
import { router } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import { AccountAvatar } from "@/components/account-avatar";
import { countLabel, metricNumber } from "@/components/analytics-results";
import { DailyBars } from "@/components/daily-bars";
import { Figure } from "@/components/figure";
import { NativeText as Text } from "@/components/native-text";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { Segments } from "@/components/segments";
import { BodyText, Card, ContentTitle, SectionHeader } from "@/components/ui";
import { accountHandle, formatDateTime, platformLabel } from "@/lib/format";
import { useLinkReport, type MobileAccount } from "@/lib/queries";
import { shortLinkLabel } from "@/lib/tracked-links";
import { useNativeTheme } from "@/theme";

const PERIODS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "Year" },
] as const;
type Period = (typeof PERIODS)[number]["value"];

const DIMENSIONS = [
  ["link", "Links"],
  ["referrer", "Sources"],
  ["campaign", "Campaigns"],
  ["country", "Countries"],
  ["device", "Devices"],
  ["browser", "Browsers"],
  ["os", "Systems"],
  ["target", "Destinations"],
] as const;

export const linksUnsupported = (error: unknown) =>
  Boolean(error && typeof error === "object" && "status" in error && error.status === 404);

function breakdownLabel(dimension: string, label: string, report: TrackedLinkReport) {
  if (!label || label.toLowerCase() === "unknown") return "Unknown";
  if (dimension === "link") {
    const link = report.links.find(({ id }) => id === label);
    return link ? link.title || shortLinkLabel(link.short_url) : "Deleted link";
  }
  if (dimension === "target") return shortLinkLabel(label);
  return dimension === "device" || label === "other"
    ? label[0].toUpperCase() + label.slice(1)
    : label;
}

/** Clicks for one link, or for every link in the Workspace. */
export function LinkReport({
  linkId,
  accounts,
}: {
  linkId?: string;
  accounts: readonly MobileAccount[];
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const [period, setPeriod] = useState<Period>("30");
  const query = useLinkReport({ link_id: linkId, days: Number(period) });
  const report = query.data;
  return (
    <View style={{ gap: spacing.large }}>
      <Segments<Period>
        variant="underline"
        values={PERIODS}
        selected={period}
        onSelect={setPeriod}
      />
      <ReportState query={query} />
      {report ? (
        <>
          <View style={{ gap: spacing.small, opacity: query.isPlaceholderData ? 0.6 : 1 }}>
            <Text
              accessibilityLiveRegion="polite"
              style={[
                typography.headlineLarge,
                { color: colors.onSurface, fontVariant: ["tabular-nums"] },
              ]}
            >
              {countLabel(report.clicks, "click", metricNumber)}
            </Text>
            {report.clicks && report.daily.length ? (
              <DailyBars
                points={report.daily.map(({ day, clicks }) => ({ date: day, value: clicks }))}
                label="Clicks"
              />
            ) : (
              <BodyText>No clicks in this period.</BodyText>
            )}
            {report.partial ? (
              <BodyText>Some clicks in this period could not be counted.</BodyText>
            ) : null}
          </View>
          <Breakdowns report={report} />
          {linkId ? <Placements report={report} accounts={accounts} /> : null}
          {report.days > 30 && report.clicks ? (
            <BodyText>Choose 30 days or less to see sources, countries and devices.</BodyText>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function ReportState({ query }: { query: ReturnType<typeof useLinkReport> }) {
  const retry = () => void query.refetch();
  if (query.data)
    return query.isError ? (
      <QueryNotice
        message="Could not refresh clicks. Saved results remain visible."
        retry={retry}
      />
    ) : query.fetchStatus === "paused" ? (
      <QueryNotice message="You are offline. Saved results remain visible." offline />
    ) : null;
  if (query.isError)
    return (
      <InitialQueryError
        title="Could not load clicks"
        message={query.error instanceof Error ? query.error.message : "Try again."}
        retry={retry}
      />
    );
  return (
    <DelayedQueryPlaceholder
      pending={query.isPending}
      shape="detail"
      offline={query.fetchStatus === "paused"}
    />
  );
}

function Breakdowns({ report }: { report: TrackedLinkReport }) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  return DIMENSIONS.map(([dimension, title]) => {
    const rows = report.breakdowns
      .filter((item) => item.dimension === dimension && item.clicks > 0)
      .sort((left, right) => right.clicks - left.clicks)
      .slice(0, 5);
    if (!rows.length) return null;
    return (
      <View key={dimension} style={{ gap: spacing.small }}>
        <ContentTitle>{title}</ContentTitle>
        {rows.map((row) => {
          const label = breakdownLabel(dimension, row.label, report);
          return (
            <View
              key={row.label}
              accessible
              accessibilityLabel={`${label}, ${countLabel(row.clicks, "click")}`}
              style={{ gap: spacing.extraSmall }}
            >
              <View style={{ flexDirection: "row", alignItems: "baseline", gap: spacing.medium }}>
                <BodyText numberOfLines={1} style={{ flex: 1, color: colors.onSurface }}>
                  {label}
                </BodyText>
                <Text
                  style={[
                    typography.labelLarge,
                    { color: colors.onSurface, fontVariant: ["tabular-nums"] },
                  ]}
                >
                  {metricNumber(row.clicks)}
                </Text>
              </View>
              <View style={{ height: 4, backgroundColor: colors.surfaceContainer }}>
                <View
                  style={{
                    height: 4,
                    width: `${(row.clicks / rows[0].clicks) * 100}%`,
                    backgroundColor: colors.primary,
                  }}
                />
              </View>
            </View>
          );
        })}
      </View>
    );
  });
}

type Placement = TrackedLinkReport["placements"][number];

function Placements({
  report,
  accounts,
}: {
  report: TrackedLinkReport;
  accounts: readonly MobileAccount[];
}) {
  const { spacing } = useNativeTheme().manifest;
  if (!report.placements.length) return null;
  return (
    <View style={{ gap: spacing.small }}>
      <ContentTitle>Posts with this link</ContentTitle>
      {report.placements.map((placement, index) => (
        <PlacementRow
          // A thread can carry the same link twice on one account.
          key={`${placement.publication_id}:${placement.account_id}:${index}`}
          placement={placement}
          accounts={accounts}
          detail={[placement.title, formatDateTime(placement.published_at)]
            .filter(Boolean)
            .join(" · ")}
          hint="Opens this post"
          onPress={() =>
            router.push({
              pathname: "/publications/[id]",
              params: { id: placement.publication_id },
            })
          }
        />
      ))}
    </View>
  );
}

function PlacementRow({
  placement,
  accounts,
  detail,
  hint,
  onPress,
}: {
  placement: Placement;
  accounts: readonly MobileAccount[];
  detail: string;
  hint: string;
  onPress: () => void;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const account = accounts.find(({ id }) => id === placement.account_id);
  const name = accountHandle(
    account?.account_username,
    platformLabel(placement.platform),
    placement.platform,
    account?.alias,
  );
  // A link used on several accounts or posts cannot say which one earned a click.
  const result = placement.shared
    ? "Shared link, clicks not split by account or post"
    : countLabel(placement.clicks, "click", metricNumber);
  return (
    <PressableSurface
      accessibilityRole="button"
      accessibilityLabel={[name, detail, result].join(", ")}
      accessibilityHint={hint}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.medium,
        minHeight: 56,
        paddingVertical: spacing.small,
      }}
    >
      <AccountAvatar
        name={name}
        platform={placement.platform}
        avatarUrl={account?.account_avatar_url}
      />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={[typography.labelLarge, { color: colors.onSurface }]}>
          {name}
        </Text>
        <BodyText numberOfLines={1}>{detail}</BodyText>
        {placement.shared ? <BodyText>{result}</BodyText> : null}
      </View>
      {placement.shared ? null : (
        <Text style={[typography.labelLarge, { color: colors.onSurface, maxWidth: "40%" }]}>
          {result}
        </Text>
      )}
    </PressableSurface>
  );
}

/** Tracked clicks for a published post. Stays out of the way when it has no tracked links. */
export function PostLinkClicks({
  publicationId,
  accounts,
}: {
  publicationId: string;
  accounts: readonly MobileAccount[];
}) {
  const { spacing } = useNativeTheme().manifest;
  const query = useLinkReport({ publication_id: publicationId, days: 365 });
  const report = query.data;
  if (!report)
    return query.isError && !linksUnsupported(query.error) ? (
      <QueryNotice message="Could not load link clicks." retry={() => void query.refetch()} />
    ) : null;
  if (!report.placements.length) return null;
  // Older servers omit has_attributable_links; an exclusive placement still proves it.
  const attributable =
    Boolean(report.has_attributable_links) || report.placements.some(({ shared }) => !shared);
  return (
    <View style={{ gap: spacing.small }}>
      <SectionHeader label="Link clicks · past year" />
      {query.isError ? (
        <QueryNotice
          message="Could not refresh clicks. Saved results remain visible."
          retry={() => void query.refetch()}
        />
      ) : null}
      <Card style={{ gap: spacing.small, paddingVertical: spacing.medium }}>
        {attributable ? (
          report.partial && report.clicks === 0 ? (
            <BodyText>Clicks are still being counted.</BodyText>
          ) : (
            <Figure
              accessibilityLabel={`${countLabel(report.clicks, "click", metricNumber)} on this post`}
              size="medium"
              unit={report.clicks === 1 ? "click" : "clicks"}
              value={metricNumber(report.clicks)}
            />
          )
        ) : null}
        {report.placements.map((placement, index) => {
          const link = report.links.find(({ id }) => id === placement.link_id);
          return (
            <PlacementRow
              key={`${placement.link_id}:${placement.account_id}:${index}`}
              placement={placement}
              accounts={accounts}
              detail={link ? shortLinkLabel(link.short_url) : "Tracked link"}
              hint="Opens the click report"
              onPress={() =>
                router.push({ pathname: "/links/[id]", params: { id: placement.link_id } })
              }
            />
          );
        })}
        {report.placements.some(({ shared }) => shared) ? (
          <BodyText>
            A shared link is used on more than one account or post, so its clicks are not credited
            to one account. They count toward this post’s total only when no other post uses the
            link.
          </BodyText>
        ) : null}
        {report.partial ? <BodyText>Some clicks could not be counted.</BodyText> : null}
      </Card>
    </View>
  );
}
