import type { AnalyticsOverview } from "@openpost/query-catalog";
import { hasEngagementMeasurement } from "@openpost/query-catalog";
import { View, StyleSheet } from "react-native";
import { AccountAvatar } from "./account-avatar";
import { NativeText as Text } from "./native-text";
import { PlatformIcon } from "./platform-icon";
import { PressableSurface } from "./pressable-row";
import { BodyText, ContentTitle } from "./ui";
import { useNativeTheme } from "@/theme";
import { accountHandle, platformLabel } from "@/lib/format";

export type AnalyticsPost = NonNullable<AnalyticsOverview["content"]>[number];
const grouped = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

/** Hermes has no compact notation, so shorten large counts here: 9,870, 62.7K, 1.2M. */
export function metricNumber(value: number): string {
  const size = Math.abs(value);
  if (size >= 999_950) return `${grouped.format(Math.round(value / 100_000) / 10)}M`;
  if (size >= 10_000) return `${grouped.format(Math.round(value / 100) / 10)}K`;
  return grouped.format(value);
}

/** "permission_required" reads "Permission required". */
export function sentenceCase(value: string): string {
  const words = value.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function countLabel(
  count: number,
  label: string,
  format: (value: number) => string = String,
) {
  return `${format(count)} ${label}${count === 1 ? "" : "s"}`;
}

function visibilityLabel({ basis, value }: NonNullable<AnalyticsPost["visibility"]>) {
  const name =
    basis === "post_displays"
      ? "post impression"
      : basis === "video_views"
        ? "video view"
        : "content view";
  return countLabel(value, name, metricNumber);
}

export type AnalyticsMetric = "visibility" | "engagement" | "followers";

/** One line per account, with the metric chosen above as the only number. */
export function AnalyticsAccountPerformance({
  overview,
  metric,
  onSelect,
}: {
  overview: AnalyticsOverview;
  metric: AnalyticsMetric;
  /** Leave out when the page already shows a single account. */
  onSelect?: (accountId: string) => void;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  return (
    <View>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: spacing.small,
        }}
      >
        <ContentTitle>Accounts</ContentTitle>
        {overview.performance?.length ? <BodyText>{sentenceCase(metric)}</BodyText> : null}
      </View>
      {!overview.performance?.length ? (
        <BodyText style={{ paddingTop: spacing.small }}>
          No account results in this period.
        </BodyText>
      ) : (
        overview.performance.map((account) => {
          const handle = accountHandle(
            account.username,
            platformLabel(account.platform),
            account.platform,
          );
          const value = accountMetric(account, metric);
          const delta = metric === "followers" ? account.follower_delta : undefined;
          const change = delta ? `${delta > 0 ? "+" : ""}${metricNumber(delta)}` : "";
          // The avatar badge already shows the network.
          const detail = [
            countLabel(account.publication_count, "post"),
            account.status === "ok" ? "" : sentenceCase(account.status),
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <PressableSurface
              key={account.account_id}
              accessibilityRole={onSelect ? "button" : "text"}
              accessibilityLabel={[
                handle,
                platformLabel(account.platform),
                detail,
                `${sentenceCase(metric)} ${value ?? "not measured"}`,
                change && `Change ${change}`,
              ]
                .filter(Boolean)
                .join(", ")}
              accessibilityHint={onSelect ? "Shows results for this account only" : undefined}
              disabled={!onSelect}
              onPress={() => onSelect?.(account.account_id)}
              containerStyle={{
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: colors.outlineVariant,
              }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: spacing.medium,
                minHeight: 64,
                paddingVertical: spacing.small,
              }}
            >
              <AccountAvatar
                name={account.username}
                platform={account.platform}
                avatarUrl={account.avatar_url}
              />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={[typography.bodyLarge, { color: colors.onSurface }]}>
                  {handle}
                </Text>
                <BodyText numberOfLines={2}>{detail}</BodyText>
              </View>
              <View style={{ alignItems: "flex-end" }}>
                <Text
                  style={[
                    typography.titleMedium,
                    { color: colors.onSurface, fontVariant: ["tabular-nums"] },
                  ]}
                >
                  {value ?? "–"}
                </Text>
                {change ? <BodyText>{change}</BodyText> : null}
              </View>
            </PressableSurface>
          );
        })
      )}
    </View>
  );
}

function accountMetric(
  account: NonNullable<AnalyticsOverview["performance"]>[number],
  metric: AnalyticsMetric,
): string | null {
  if (metric === "followers")
    return account.followers === undefined ? null : metricNumber(account.followers);
  const result = account[metric];
  return result.measured ? metricNumber(result.value) : null;
}

export function AnalyticsPostResult({
  post,
  onInspect,
}: {
  post: AnalyticsPost;
  onInspect: (post: AnalyticsPost) => void;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const title = post.title || post.excerpt || "Untitled post";
  const handle = accountHandle(post.username, platformLabel(post.platform), post.platform);
  const outside = post.reference.type === "external" ? "Outside OpenPost" : "";
  const results = [
    post.visibility ? visibilityLabel(post.visibility) : "Visibility unavailable",
    hasEngagementMeasurement(post)
      ? countLabel(post.engagement, "engagement", metricNumber)
      : "Engagement unavailable",
  ].join(" · ");
  return (
    <PressableSurface
      accessibilityLabel={[title, platformLabel(post.platform), handle, outside, results]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint="Shows every result for this post"
      onPress={() => onInspect(post)}
      containerStyle={{
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.outlineVariant,
      }}
      style={{ gap: spacing.extraSmall, paddingVertical: spacing.medium }}
    >
      <Text numberOfLines={2} style={[typography.bodyLarge, { color: colors.onSurface }]}>
        {title}
      </Text>
      <View
        style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: spacing.small }}
      >
        <PlatformIcon platform={post.platform} size={15} />
        <BodyText style={{ flexShrink: 1 }}>
          {[results, outside].filter(Boolean).join(" · ")}
        </BodyText>
      </View>
    </PressableSurface>
  );
}

export function AnalyticsCoverage({ overview }: { overview: AnalyticsOverview }) {
  const { spacing } = useNativeTheme().manifest;
  return (
    <View style={{ gap: spacing.medium }}>
      <BodyText>
        Visibility counts displays or plays, including repeats. It does not measure unique viewers
        or completed reads.
      </BodyText>
      <BodyText>
        OpenPost uses impressions when available, otherwise views. YouTube video views appear only
        in individual results.
      </BodyText>
      <BodyText>
        Visibility measured for {overview.summary.visibility?.measured ?? 0} of{" "}
        {countLabel(overview.content_total, "variant")}.
      </BodyText>
      {(overview.visibility_breakdown ?? []).map((item) => (
        <BodyText key={`${item.platform}:${item.metric}:${item.basis}`}>
          {platformLabel(item.platform)}: {visibilityLabel(item)} from{" "}
          {countLabel(item.measured, "variant")}.
        </BodyText>
      ))}
      {(overview.performance ?? [])
        .filter(
          (account) =>
            account.platform !== "youtube" && account.visibility.measured < account.published,
        )
        .map((account) => (
          <BodyText key={account.account_id}>
            {platformLabel(account.platform)} · {account.username}:{" "}
            {countLabel(account.published - account.visibility.measured, "variant")} without
            visibility data.
          </BodyText>
        ))}
      <BodyText>
        Totals cover the lifetime of posts published in the selected period. Trends show changes
        between daily snapshots. Follower changes are measured separately.
      </BodyText>
    </View>
  );
}
