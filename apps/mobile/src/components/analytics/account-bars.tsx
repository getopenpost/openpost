import type { AnalyticsOverview } from "@openpost/query-catalog";
import { useMemo } from "react";
import { View } from "react-native";

import { metricNumber, sentenceCase } from "@/components/analytics-results";
import { DitherFill } from "@/components/dither-fill";
import { useTone, type Tone } from "@/components/icon-tile";
import { NativeText } from "@/components/native-text";
import { PlatformIcon } from "@/components/platform-icon";
import { PressableSurface } from "@/components/pressable-row";
import { BodyText, Card, SectionHeader } from "@/components/ui";
import { accountTotals, type TrendMetric } from "@/lib/analytics-trend";
import { accountHandle, platformKey, platformLabel } from "@/lib/format";
import { useNativeTheme } from "@/theme";

const TITLES: Record<TrendMetric, string> = {
  visibility: "Where people saw you",
  engagement: "Where people responded",
  followers: "Where people followed you",
};
const TONES: readonly Tone[] = ["blue", "accent", "violet", "green", "amber"];
const BAR_HEIGHT = 10;

type Account = NonNullable<AnalyticsOverview["performance"]>[number];

const accountTrouble = ({ status }: Account) => (status === "ok" ? "" : sentenceCase(status));

/** What each account added in the period. Together the bars make the number above them. */
export function AccountBars({
  metric,
  onSelect,
  overview,
}: {
  metric: TrendMetric;
  /** Leave out when the page already shows a single account. */
  onSelect?: (accountId: string) => void;
  overview: AnalyticsOverview;
}) {
  const rows = useMemo(() => {
    const totals = accountTotals(overview.trends[metric] ?? []);
    return (overview.performance ?? [])
      .map((account) => ({ account, value: totals.get(account.account_id) ?? null }))
      .sort((a, b) => (b.value ?? -Infinity) - (a.value ?? -Infinity));
  }, [metric, overview]);
  if (!rows.length) return null;
  const most = Math.max(1, ...rows.map(({ value }) => value ?? 0));
  const troubles = rows.map(({ account }) => accountTrouble(account));
  // Said once when it holds for every account.
  const shared = rows.length > 1 && troubles.every((trouble) => trouble === troubles[0]);
  const networks = rows.map(({ account }) => platformKey(account.platform));
  return (
    <View>
      <SectionHeader label={TITLES[metric]} />
      <Card style={{ paddingHorizontal: 0, paddingVertical: 8 }}>
        {rows.map(({ account, value }, index) => (
          <AccountBar
            key={account.account_id}
            account={account}
            metric={metric}
            // The network says enough until a second account of it is listed.
            name={
              networks.filter((network) => network === networks[index]).length > 1
                ? accountHandle(account.username, platformLabel(account.platform), account.platform)
                : platformLabel(account.platform)
            }
            onSelect={onSelect}
            share={Math.max(0, value ?? 0) / most}
            trouble={shared ? "" : troubles[index]}
            tone={TONES[index % TONES.length]}
            value={value}
          />
        ))}
        {shared && troubles[0] ? (
          <BodyText style={{ paddingHorizontal: 15, paddingVertical: 6 }}>
            {`${troubles[0]} for all accounts`}
          </BodyText>
        ) : null}
      </Card>
    </View>
  );
}

function AccountBar({
  account,
  metric,
  name,
  onSelect,
  share,
  tone,
  trouble,
  value,
}: {
  account: Account;
  metric: TrendMetric;
  name: string;
  onSelect?: (accountId: string) => void;
  share: number;
  tone: Tone;
  trouble: string;
  value: number | null;
}) {
  const { colors, typography } = useNativeTheme().manifest;
  const color = useTone(tone);
  const shown =
    value === null
      ? "Not measured"
      : `${metric === "followers" && value > 0 ? "+" : ""}${metricNumber(value)}`;
  return (
    <PressableSurface
      accessibilityRole={onSelect ? "button" : "text"}
      accessibilityLabel={[
        platformLabel(account.platform),
        accountHandle(account.username, "", account.platform),
        shown,
        trouble,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint={onSelect ? "Shows results for this account only" : undefined}
      disabled={!onSelect}
      onPress={() => onSelect?.(account.account_id)}
      style={{
        alignItems: "center",
        flexDirection: "row",
        gap: 12,
        paddingHorizontal: 15,
        paddingVertical: 6,
      }}
    >
      <PlatformIcon platform={account.platform} size={18} color={colors.onSurfaceVariant} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: "row", gap: 8, justifyContent: "space-between" }}>
          <NativeText
            numberOfLines={1}
            style={[
              typography.labelLarge,
              { color: colors.onSurface, flexShrink: 1, fontSize: 14 },
            ]}
          >
            {name}
          </NativeText>
          <BodyText style={{ fontVariant: ["tabular-nums"] }}>{shown}</BodyText>
        </View>
        {value === null ? null : (
          <View
            style={{
              borderBottomEndRadius: 2,
              borderTopEndRadius: 2,
              height: BAR_HEIGHT,
              marginTop: 5,
              overflow: "hidden",
              width: `${Math.max(1, share * 100)}%`,
            }}
          >
            <DitherFill base={0.4} color={color} direction="right" />
          </View>
        )}
        {trouble ? <BodyText>{trouble}</BodyText> : null}
      </View>
    </PressableSurface>
  );
}
