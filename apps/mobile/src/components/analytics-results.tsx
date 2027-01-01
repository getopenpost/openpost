import type { AnalyticsOverview } from "@openpost/query-catalog";
import { hasEngagementMeasurement } from "@openpost/query-catalog";
import { View } from "react-native";
import { NativeText as Text } from "./native-text";
import { PlatformIcon } from "./platform-icon";
import { PressableSurface } from "./pressable-row";
import { BodyText } from "./ui";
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
      style={{ gap: spacing.extraSmall, paddingHorizontal: 15, paddingVertical: 13 }}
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
