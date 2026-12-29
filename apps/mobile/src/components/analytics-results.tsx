import type { AnalyticsOverview } from "@openpost/query-catalog";
import { hasEngagementMeasurement } from "@openpost/query-catalog";
import { View, StyleSheet } from "react-native";
import { AccountAvatar } from "./account-avatar";
import { BodyText, Button, ContentSection, ContentTitle } from "./ui";
import { useNativeTheme } from "@/theme";
import { accountHandle, platformLabel } from "@/lib/format";

export type AnalyticsPost = NonNullable<AnalyticsOverview["content"]>[number];
export const metricNumber = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
}).format;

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

export function AnalyticsAccountPerformance({
  overview,
  onSelect,
}: {
  overview: AnalyticsOverview;
  onSelect: (accountId: string) => void;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  return (
    <View style={{ gap: spacing.small }}>
      <ContentTitle>Account performance</ContentTitle>
      {!overview.performance?.length ? (
        <BodyText>No account results in this period.</BodyText>
      ) : (
        overview.performance.map((account) => (
          <ContentSection
            key={account.account_id}
            style={{
              borderBottomWidth: StyleSheet.hairlineWidth,
              borderBottomColor: colors.outlineVariant,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                gap: spacing.small,
                alignItems: "center",
              }}
            >
              <AccountAvatar
                name={account.username}
                platform={account.platform}
                avatarUrl={account.avatar_url}
              />
              <View style={{ flex: 1, minWidth: 0 }}>
                <ContentTitle selectable>
                  {accountHandle(
                    account.username,
                    platformLabel(account.platform),
                    account.platform,
                  )}
                </ContentTitle>
                <BodyText>
                  {platformLabel(account.platform)} ·{" "}
                  {countLabel(account.publication_count, "post")} ·{" "}
                  {countLabel(account.published, "published variant")}
                </BodyText>
              </View>
            </View>
            <BodyText>
              Visibility{" "}
              {account.visibility.measured ? metricNumber(account.visibility.value) : "unavailable"}{" "}
              · Engagement{" "}
              {account.engagement.measured ? metricNumber(account.engagement.value) : "unavailable"}
            </BodyText>
            <BodyText>
              {account.followers === undefined
                ? "Followers unavailable"
                : countLabel(account.followers, "follower", metricNumber)}
              {account.follower_delta === undefined
                ? ""
                : ` · Change ${account.follower_delta > 0 ? "+" : ""}${metricNumber(account.follower_delta)}`}
            </BodyText>
            {account.status !== "ok" ? (
              <BodyText>Status: {account.status.replaceAll("_", " ")}</BodyText>
            ) : null}
            {(overview.accounts?.length ?? 0) > 1 ? (
              <Button
                title="Show only this account"
                accessibilityLabel={`Show results only for ${account.username} on ${platformLabel(account.platform)}`}
                intent="quiet"
                onPress={() => onSelect(account.account_id)}
              />
            ) : null}
          </ContentSection>
        ))
      )}
    </View>
  );
}

export function AnalyticsPostResult({
  post,
  rank,
  onInspect,
}: {
  post: AnalyticsPost;
  rank?: number;
  onInspect: (post: AnalyticsPost) => void;
}) {
  const { colors } = useNativeTheme().manifest;
  const title = post.title || post.excerpt || "Untitled post";
  return (
    <ContentSection
      style={{
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.outlineVariant,
      }}
    >
      <ContentTitle numberOfLines={2}>
        {rank ? `${rank}. ` : ""}
        {title}
      </ContentTitle>
      <BodyText>
        {platformLabel(post.platform)} ·{" "}
        {accountHandle(post.username, platformLabel(post.platform), post.platform)}
        {post.reference.type === "external" ? " · Outside OpenPost" : ""}
      </BodyText>
      <BodyText>
        {post.visibility ? visibilityLabel(post.visibility) : "Visibility unavailable"} ·{" "}
        {hasEngagementMeasurement(post)
          ? countLabel(post.engagement, "engagement", metricNumber)
          : "Engagement unavailable"}
      </BodyText>
      <Button
        title="View results"
        accessibilityLabel={`View results for ${title}`}
        intent="quiet"
        onPress={() => onInspect(post)}
      />
    </ContentSection>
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
