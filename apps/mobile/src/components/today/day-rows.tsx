import type { Today } from "@openpost/query-catalog";
import { router } from "expo-router";
import { View } from "react-native";

import { metricNumber } from "@/components/analytics-results";
import { Figure } from "@/components/figure";
import { NativeText } from "@/components/native-text";
import { NetworkMarks } from "@/components/network-marks";
import { PressableSurface, RowGroup } from "@/components/pressable-row";
import { ThemeIcon } from "@/components/theme-icon";
import { BodyText, SectionHeader } from "@/components/ui";
import { dayTitle, formatTime } from "@/lib/format";
import { openComposer } from "@/lib/open-composer";
import type { Publication } from "@/lib/query-cache";
import { postWords } from "@/lib/today-view";
import { useNativeTheme, withAlpha } from "@/theme";

import { openPost, postPlatforms } from "./up-next";
import { openInApp, webAddress } from "@/lib/open-link";

export function LaterPosts({ posts, title }: { posts: readonly Publication[]; title: string }) {
  const { colors, typography } = useNativeTheme().manifest;
  return (
    <RowGroup title={title}>
      {posts.map((post) => (
        <PressableSurface
          key={post.id}
          accessibilityLabel={[
            formatTime(post.scheduled_at),
            postWords(post),
            postPlatforms(post).join(", "),
          ].join(". ")}
          onPress={() => openPost(post)}
          style={{ gap: 6, paddingHorizontal: 15, paddingVertical: 14 }}
        >
          <Figure size="small" value={formatTime(post.scheduled_at)} />
          <NativeText
            numberOfLines={2}
            style={[typography.bodyMedium, { color: colors.onSurface, fontSize: 15 }]}
          >
            {postWords(post)}
          </NativeText>
          <NetworkMarks platforms={postPlatforms(post)} size={14} />
        </PressableSurface>
      ))}
    </RowGroup>
  );
}

/** Posting times nobody has filled. Pressing one starts a post for it. */
export function FreeTimes({ now, times }: { now: number; times: readonly string[] }) {
  const { colors, shape } = useNativeTheme().manifest;
  return (
    <View>
      <SectionHeader label="Free times" />
      <View style={{ gap: 10 }}>
        {times.map((at) => {
          const day = dayTitle(new Date(at), new Date(now));
          return (
            <PressableSurface
              key={at}
              accessibilityLabel={`Write a post for ${day} at ${formatTime(at)}`}
              onPress={() => openComposer({ at })}
              style={{
                alignItems: "center",
                borderColor: withAlpha(colors.onSurfaceVariant, 0.45),
                borderRadius: shape.large,
                borderStyle: "dashed",
                borderWidth: 1.5,
                flexDirection: "row",
                gap: 12,
                justifyContent: "flex-start",
                paddingHorizontal: 15,
                paddingVertical: 8,
              }}
            >
              <Figure size="small" color={colors.onSurfaceVariant} value={formatTime(at)} />
              <BodyText style={{ flex: 1 }}>{day}</BodyText>
              <ThemeIcon role="add" size={20} tintColor={colors.link} />
            </PressableSurface>
          );
        })}
      </View>
    </View>
  );
}

export function BestPost({ best }: { best: NonNullable<Today["week"]["best"]> }) {
  const { colors, typography } = useNativeTheme().manifest;
  const { publication_id, reached } = best;
  const external = webAddress(best.external_url);
  const title = best.title || "Untitled post";
  return (
    <RowGroup title="Best this week">
      <PressableSurface
        accessibilityLabel={`${title}. Seen ${metricNumber(reached)} times`}
        disabled={!publication_id && !external}
        onPress={() => {
          if (publication_id)
            router.push({ pathname: "/publications/[id]", params: { id: publication_id } });
          else if (external) void openInApp(external).catch(() => undefined);
        }}
        style={{
          alignItems: "center",
          flexDirection: "row",
          gap: 14,
          paddingHorizontal: 15,
          paddingVertical: 14,
        }}
      >
        <View style={{ flex: 1, gap: 6, minWidth: 0 }}>
          <NativeText
            numberOfLines={2}
            style={[typography.bodyMedium, { color: colors.onSurface, fontSize: 15 }]}
          >
            {title}
          </NativeText>
          <NetworkMarks platforms={best.platforms ?? []} size={14} />
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <Figure size="small" value={metricNumber(reached)} />
          <BodyText>seen</BodyText>
        </View>
      </PressableSurface>
    </RowGroup>
  );
}
