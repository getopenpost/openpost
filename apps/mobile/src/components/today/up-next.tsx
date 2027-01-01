import type { Publication } from "@/lib/query-cache";
import { router } from "expo-router";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { DitherFill } from "@/components/dither-fill";
import { Figure } from "@/components/figure";
import { MediaImage } from "@/components/media-image";
import { NativeText } from "@/components/native-text";
import { NetworkMarks } from "@/components/network-marks";
import { PressableSurface } from "@/components/pressable-row";
import { BodyText, Button, Card } from "@/components/ui";
import { dayTitle, formatTime } from "@/lib/format";
import { openComposer } from "@/lib/open-composer";
import { postWords, timeUntil } from "@/lib/today-view";
import { appearanceLayoutPresentation, useNativeTheme } from "@/theme";

const THUMBNAIL = 58;

export const postPlatforms = (publication: Publication) =>
  (publication.renditions ?? []).map(({ platform }) => platform);

export function openPost(publication: Publication) {
  router.push({ pathname: "/publications/[id]", params: { id: publication.id } });
}

/** The day is said only when it is not today. */
export function whenLabel(at: string, now: number): string {
  const day = dayTitle(new Date(at), new Date(now));
  return day === "Today" ? timeUntil(at, now) : day;
}

/** The next post to go out: its time first, then its words and where it goes. */
export function UpNext({
  canEdit,
  now,
  onMove,
  publication,
}: {
  canEdit: boolean;
  now: number;
  onMove: (publication: Publication) => void;
  publication: Publication;
}) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const stacked = appearanceLayoutPresentation(useWindowDimensions().fontScale).stackContent;
  const at = publication.scheduled_at ?? "";
  const words = postWords(publication);
  const sending = publication.status === "publishing";
  const when = sending ? "Going out now" : whenLabel(at, now);
  const picture = publication.media?.find(
    ({ mime_type, poster_thumbnail_url }) => mime_type.startsWith("image/") || poster_thumbnail_url,
  );
  // A post on its way can no longer change.
  const changeable = canEdit && !sending && Date.parse(at) > now;
  return (
    <Card style={{ overflow: "hidden", padding: 0 }}>
      <DitherFill
        color={colors.primary}
        direction="up"
        flatOpacity={0.1}
        opacity={0.55}
        reach={0.6}
      />
      <PressableSurface
        accessibilityLabel={[
          `Up next, ${formatTime(at)}, ${when}`,
          words,
          postPlatforms(publication).join(", "),
        ].join(". ")}
        accessibilityHint="Opens the post"
        pressedColor="transparent"
        onPress={() => openPost(publication)}
        style={{ padding: spacing.large, paddingBottom: changeable ? 0 : spacing.large }}
      >
        <View
          style={{
            alignItems: stacked ? "flex-start" : "baseline",
            flexDirection: stacked ? "column" : "row",
            gap: stacked ? 2 : spacing.small,
            justifyContent: "space-between",
            marginBottom: 10,
          }}
        >
          <View style={{ flexShrink: 1 }}>
            <Figure value={formatTime(at)} />
          </View>
          <NativeText style={[typography.labelLarge, { color: colors.onSurface, fontSize: 14 }]}>
            {when}
          </NativeText>
        </View>
        <View style={{ alignItems: "center", flexDirection: "row", gap: 12 }}>
          <NativeText
            numberOfLines={3}
            style={[
              typography.bodyLarge,
              { color: colors.onSurface, flex: 1, fontSize: 16, lineHeight: 22 },
            ]}
          >
            {words}
          </NativeText>
          {picture ? (
            <MediaImage
              uri={picture.poster_thumbnail_url || picture.url}
              size="md"
              contentFit="cover"
              style={{ borderRadius: shape.medium, height: THUMBNAIL, width: THUMBNAIL }}
            />
          ) : null}
        </View>
        <View style={{ marginTop: 10 }}>
          <NetworkMarks color={colors.onSurface} platforms={postPlatforms(publication)} size={16} />
        </View>
      </PressableSurface>
      {changeable ? (
        <View
          style={{
            flexDirection: stacked ? "column" : "row",
            gap: spacing.small,
            padding: spacing.large,
            paddingTop: 15,
          }}
        >
          <Button
            title="Edit"
            accessibilityHint="Opens the post in the editor"
            style={stacked ? undefined : styles.grow}
            onPress={() =>
              router.push({ pathname: "/publications/[id]/edit", params: { id: publication.id } })
            }
          />
          <Button title="Move" icon="clock" intent="ordinary" onPress={() => onMove(publication)} />
        </View>
      ) : null}
    </Card>
  );
}

/** Nothing is planned, so the card offers the next time that is still free. */
export function NothingPlanned({
  at,
  canEdit,
  now,
}: {
  at: string | undefined;
  canEdit: boolean;
  now: number;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const day = at ? dayTitle(new Date(at), new Date(now)) : "";
  return (
    <Card style={{ gap: spacing.medium }}>
      {at ? (
        <View>
          <Figure value={formatTime(at)} />
          <BodyText>{`${day} is free`}</BodyText>
        </View>
      ) : (
        <NativeText style={[typography.bodyLarge, { color: colors.onSurface }]}>
          Nothing planned for today or tomorrow
        </NativeText>
      )}
      {canEdit ? (
        <Button
          title="Write"
          icon="compose"
          onPress={() => openComposer(at ? { at } : undefined)}
        />
      ) : null}
    </Card>
  );
}

const styles = StyleSheet.create({ grow: { flex: 1 } });
