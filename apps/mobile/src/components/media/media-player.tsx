import type { MediaListItem } from "@openpost/query-catalog";
import { useEvent } from "expo";
import { useVideoPlayer, VideoView } from "expo-video";
import { useSyncExternalStore } from "react";
import { ActivityIndicator, View } from "react-native";

import { mediaKind } from "@/components/media/media-words";
import { BodyText, Button } from "@/components/ui";
import { getToken, getTokenMutationRevision, subscribeToken } from "@/lib/api/token-store";
import { mediaImageSource, type MediaSource } from "@/lib/media-source";
import { getServer, getServerMutationRevision, subscribeServer } from "@/lib/server";
import { useProxyMediaSource } from "@/lib/use-proxy-media-source";
import { useNativeTheme } from "@/theme";

/** Plays a video or a sound from the library, with the session that may read it. */
export function MediaPlayer({ item }: { item: MediaListItem }) {
  const { colors } = useNativeTheme().manifest;
  const server = useSyncExternalStore(subscribeServer, getServer);
  const token = useSyncExternalStore(subscribeToken, getToken);
  const proxy = useProxyMediaSource(
    mediaImageSource(item.url, server?.baseUrl ?? "", token, server?.headers),
  );
  if (proxy.failed) return <BodyText accessibilityRole="alert">Could not load this file.</BodyText>;
  if (!proxy.source) return <ActivityIndicator color={colors.onSurfaceVariant} />;
  return (
    <Player
      key={`${proxy.source.uri}:${getTokenMutationRevision()}:${getServerMutationRevision()}`}
      item={item}
      source={proxy.source}
    />
  );
}

function Player({ item, source }: { item: MediaListItem; source: MediaSource }) {
  const { colors, shape, spacing } = useNativeTheme().manifest;
  const player = useVideoPlayer({ ...source, useCaching: false });
  const { status } = useEvent(player, "statusChange", { status: player.status });
  const { isPlaying } = useEvent(player, "playingChange", { isPlaying: player.playing });
  return (
    <View style={{ gap: spacing.small }}>
      {mediaKind(item.mime_type) === "video" ? (
        <VideoView
          accessibilityLabel={item.alt_text || item.original_filename || "Video"}
          contentFit="contain"
          allowsVideoFrameAnalysis={false}
          nativeControls
          player={player}
          style={{
            alignSelf: "center",
            aspectRatio: item.width && item.height ? item.width / item.height : 16 / 9,
            backgroundColor: colors.surfaceContainer,
            borderRadius: shape.large,
            maxHeight: 380,
            maxWidth: "100%",
            overflow: "hidden",
            width: "100%",
          }}
        />
      ) : (
        <Button
          title={isPlaying ? "Pause" : "Play"}
          icon={isPlaying ? "pause" : "play"}
          intent="ordinary"
          onPress={() => (isPlaying ? player.pause() : player.play())}
        />
      )}
      {status === "error" ? (
        <BodyText accessibilityRole="alert">This phone could not play the file.</BodyText>
      ) : null}
    </View>
  );
}
