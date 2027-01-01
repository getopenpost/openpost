import { PressableSurface } from "@/components/pressable-row";
import type { TrackedLinkReport } from "@openpost/query-catalog";
import { router } from "expo-router";
import { Fragment, useState } from "react";
import { StyleSheet, View } from "react-native";

import { AccountAvatar } from "@/components/account-avatar";
import { countLabel, metricNumber } from "@/components/analytics-results";
import { Figure } from "@/components/figure";
import { ClickBars } from "@/components/links/click-bars";
import { ClicksCard, type Period } from "@/components/links/clicks-card";
import { NativeText as Text } from "@/components/native-text";
import { InitialQueryError, QueryNotice } from "@/components/query-state";
import { BodyText, Card, SectionHeader } from "@/components/ui";
import { accountHandle, formatDateTime, platformLabel } from "@/lib/format";
import { useLinkReport, type MobileAccount } from "@/lib/queries";
import { shortLinkLabel } from "@/lib/tracked-links";
import { useNativeTheme } from "@/theme";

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
  const [period, setPeriod] = useState<Period>("30");
  const query = useLinkReport({ link_id: linkId, days: Number(period) });
  const report = query.data;
  return (
    <View style={{ gap: 24 }}>
      <ReportState query={query} />
      {report || query.isPending ? (
        <ClicksCard
          onPeriod={setPeriod}
          period={period}
          report={report}
          stale={query.isPlaceholderData}
        />
      ) : null}
      {report ? (
        <>
          <Breakdowns report={report} />
          {linkId ? <Placements report={report} accounts={accounts} /> : null}
          {report.days > 30 && report.clicks ? (
            <BodyText style={{ paddingHorizontal: 6 }}>
              Choose 30 days or less to see sources, countries and devices.
            </BodyText>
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
  // The card below holds its place until the clicks are here.
  return query.fetchStatus === "paused" ? (
    <QueryNotice message="Waiting for a connection." offline />
  ) : null;
}

function Breakdowns({ report }: { report: TrackedLinkReport }) {
  return DIMENSIONS.map(([dimension, title]) => {
    const rows = report.breakdowns
      .filter((item) => item.dimension === dimension && item.clicks > 0)
      .sort((left, right) => right.clicks - left.clicks)
      .slice(0, 5)
      .map(({ clicks, label }) => ({
        clicks,
        key: label,
        label: breakdownLabel(dimension, label, report),
      }));
    return rows.length ? <ClickBars key={dimension} title={title} rows={rows} /> : null;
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
  const { colors } = useNativeTheme().manifest;
  if (!report.placements.length) return null;
  return (
    <View>
      <SectionHeader label="Posts with this link" />
      <Card style={{ paddingHorizontal: 15, paddingVertical: 4 }}>
        {report.placements.map((placement, index) => (
          <Fragment
            // A thread can carry the same link twice on one account.
            key={`${placement.publication_id}:${placement.account_id}:${index}`}
          >
            {index ? (
              <View style={{ backgroundColor: colors.outline, height: StyleSheet.hairlineWidth }} />
            ) : null}
            <PlacementRow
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
          </Fragment>
        ))}
      </Card>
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
