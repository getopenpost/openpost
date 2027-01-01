import { memo, useCallback, useEffect, useRef, useState } from "react";
import { FlatList, RefreshControl, StyleSheet, View } from "react-native";
import { router } from "expo-router";
import { useQuery } from "@tanstack/react-query";
import { mediaListQueryOptions, type MediaListItem } from "@openpost/query-catalog";
import { sentenceCase } from "@/components/analytics-results";
import { NativeText as Text } from "@/components/native-text";
import { Screen, BodyText, Button, EmptyState, TextField } from "@/components/ui";
import { BottomDrawer } from "@/components/bottom-drawer";
import { PressableSurface } from "@/components/pressable-row";
import { getWorkspaceId } from "@/lib/api/token-store";
import { useCreateDraft } from "@/lib/create-draft";
import { errorHaptic } from "@/lib/haptics";
import { formatBytes } from "@/lib/format";
import { MediaImage } from "@/components/media-image";
import { Segments } from "@/components/segments";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { mobileMediaAPI } from "@/lib/inbox/api";
import { currentWorkspaceId, useWorkspaceCapabilities, useWorkspaceId } from "@/lib/queries";
import { captureWorkspaceQueryScope, workspaceQueryScopeIsCurrent } from "@/lib/query-session";
import { usePendingAction } from "@/lib/use-pending-action";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

const PAGE = 40;
const FORMAT_NAMES: Readonly<Record<string, string>> = {
  jpeg: "JPEG",
  quicktime: "MOV",
  mpeg: "MPEG",
  "svg+xml": "SVG",
  webp: "WebP",
  webm: "WebM",
  "x-wav": "WAV",
  "x-m4a": "M4A",
};

export default function MediaScreen() {
  const workspaceId = useWorkspaceId() ?? "";
  const { colors, spacing } = useNativeTheme().manifest;
  const [search, setSearch] = useState("");
  const [type, setType] = useState<"" | "image" | "video" | "audio">("");
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState("");
  const list = useRef<FlatList<MediaListItem>>(null);
  useEffect(() => {
    if (search.trim() === query) return;
    const timer = setTimeout(() => {
      setQuery(search.trim());
      setOffset(0);
    }, 300);
    return () => clearTimeout(timer);
  }, [query, search]);
  const media = useQuery(
    mediaListQueryOptions(mobileMediaAPI, workspaceId, {
      search: query,
      type,
      limit: PAGE,
      offset,
      lifecycle: "library",
    }),
  );
  const pullRefresh = usePullRefresh(media);
  const hasMediaData = media.data !== undefined;
  const filtered = Boolean(query || type);
  const total = media.data?.total ?? 0;
  const shown = media.data?.media?.length ?? 0;
  const [opened, setOpened] = useState<MediaListItem | null>(null);
  const renderMedia = useCallback(
    ({ item }: { item: MediaListItem }) => <MediaRow item={item} onOpen={setOpened} />,
    [],
  );
  function page(next: number) {
    setOffset(next);
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }
  return (
    <Screen safeTop={false}>
      <View
        style={{
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          gap: spacing.small,
        }}
      >
        <TextField
          accessibilityLabel="Search media library"
          placeholder="Search media"
          value={search}
          onChangeText={setSearch}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          clearButtonMode="while-editing"
        />
        <Segments
          variant="underline"
          values={[
            { value: "", label: "All" },
            { value: "image", label: "Images" },
            { value: "video", label: "Video" },
            { value: "audio", label: "Audio" },
          ]}
          selected={type}
          onSelect={(value) => {
            setType(value);
            setOffset(0);
          }}
        />
      </View>
      <FlatList
        ref={list}
        data={media.data?.media ?? []}
        keyExtractor={mediaKey}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: spacing.large,
          paddingBottom: spacing.extraLarge,
        }}
        refreshControl={<RefreshControl {...pullRefresh} tintColor={colors.onSurfaceVariant} />}
        ListHeaderComponent={
          <>
            <DelayedQueryPlaceholder pending={!hasMediaData && media.isPending} />
            {media.isError && !hasMediaData ? (
              <InitialQueryError
                title="Could not load media"
                message={
                  media.error instanceof Error
                    ? media.error.message
                    : "Check your connection and try again."
                }
                retry={() => void media.refetch()}
              />
            ) : null}
            {media.isError && hasMediaData ? (
              <QueryNotice
                message="Could not refresh media. The current library remains visible."
                retry={() => void media.refetch()}
              />
            ) : null}
          </>
        }
        ListEmptyComponent={
          !media.isPending && !media.isError ? (
            <View style={{ paddingTop: spacing.extraLarge }}>
              {filtered ? (
                <EmptyState
                  iconRole="search"
                  title="No matches"
                  action={{
                    label: "Show all media",
                    onPress: () => {
                      setSearch("");
                      setQuery("");
                      setType("");
                      setOffset(0);
                    },
                  }}
                />
              ) : (
                <EmptyState
                  iconRole="videoProjects"
                  title="No media yet"
                  body="Files you add to posts appear here."
                />
              )}
            </View>
          ) : null
        }
        ListFooterComponent={
          total > PAGE ? (
            <View style={{ gap: spacing.small, paddingTop: spacing.medium }}>
              <BodyText style={{ textAlign: "center" }}>
                {offset + 1} to {offset + shown} of {total}
              </BodyText>
              <View style={{ flexDirection: "row", gap: spacing.small }}>
                <Button
                  title="Previous"
                  intent="ordinary"
                  disabled={offset === 0}
                  onPress={() => page(Math.max(0, offset - PAGE))}
                  style={{ flex: 1 }}
                />
                <Button
                  title="Next"
                  intent="ordinary"
                  disabled={offset + PAGE >= total}
                  onPress={() => page(offset + PAGE)}
                  style={{ flex: 1 }}
                />
              </View>
            </View>
          ) : null
        }
        renderItem={renderMedia}
        keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
      />
      <MediaDrawer item={opened} onClose={() => setOpened(null)} />
    </Screen>
  );
}

const mediaKey = (item: MediaListItem) => item.id;

/** "image/png" reads "PNG image". Vendor and parameter noise is left out. */
function mediaTypeLabel(mime: string): string {
  const [kind, format = ""] = mime.split(";")[0].split("/");
  const name = FORMAT_NAMES[format] ?? (/^[a-z\d]{2,5}$/.test(format) ? format.toUpperCase() : "");
  const label = kind === "image" || kind === "video" || kind === "audio" ? kind : "file";
  return name ? `${name} ${label}` : label[0].toUpperCase() + label.slice(1);
}

function mediaDetail(item: MediaListItem): string {
  return [
    mediaTypeLabel(item.mime_type),
    formatBytes(item.size),
    item.processing_status && item.processing_status !== "ready"
      ? sentenceCase(item.processing_status)
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** One file, large enough to recognise, with the one thing people open it for. */
function MediaDrawer({ item, onClose }: { item: MediaListItem | null; onClose: () => void }) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const canEdit = Boolean(useWorkspaceCapabilities()?.can_edit);
  const createDraft = useCreateDraft();
  const { pending, run } = usePendingAction();
  const [error, setError] = useState<string | null>(null);
  if (!item) return null;
  const visual = item.mime_type.startsWith("image/") || item.mime_type.startsWith("video/");

  function close() {
    setError(null);
    onClose();
  }

  async function startPost(mediaId: string) {
    setError(null);
    try {
      const { publication, scope } = await createDraft.mutateAsync({
        scope: captureWorkspaceQueryScope(currentWorkspaceId()),
        text: "",
        mediaId,
      });
      if (!workspaceQueryScopeIsCurrent(scope, getWorkspaceId())) return;
      close();
      router.push({ pathname: "/publications/[id]/edit", params: { id: publication.id } });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start a post. Try again.");
      void errorHaptic();
    }
  }

  return (
    <BottomDrawer compact open title="File" dismissible={!pending} onDismiss={close}>
      {visual ? (
        <MediaImage
          uri={item.url}
          contentFit="contain"
          accessibilityLabel={item.alt_text || item.original_filename || "Preview"}
          style={{
            alignSelf: "center",
            width: "100%",
            aspectRatio: item.width && item.height ? item.width / item.height : 1.5,
            maxHeight: 320,
            borderRadius: shape.medium,
          }}
        />
      ) : null}
      <View style={{ gap: spacing.extraSmall }}>
        <Text selectable style={[typography.bodyLarge, { color: colors.onSurface }]}>
          {item.original_filename || "Untitled media"}
        </Text>
        <BodyText>{mediaDetail(item)}</BodyText>
        {item.alt_text ? <BodyText selectable>{item.alt_text}</BodyText> : null}
      </View>
      {error ? (
        <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
          {error}
        </BodyText>
      ) : null}
      {canEdit ? (
        <Button
          title="Use in a post"
          intent="focal"
          loading={pending}
          onPress={() => void run(() => startPost(item.id))}
        />
      ) : null}
    </BottomDrawer>
  );
}

const MediaRow = memo(function MediaRow({
  item,
  onOpen,
}: {
  item: MediaListItem;
  onOpen: (item: MediaListItem) => void;
}) {
  const { colors, shape, spacing, typography } = useNativeTheme().manifest;
  const name = item.original_filename || "Untitled media";
  const detail = mediaDetail(item);
  const visual = item.mime_type.startsWith("image/") || item.mime_type.startsWith("video/");
  return (
    <PressableSurface
      haptic="selection"
      accessibilityLabel={[name, item.alt_text, detail].filter(Boolean).join(", ")}
      containerStyle={{
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: colors.outlineVariant,
      }}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: spacing.medium,
        minHeight: 72,
        paddingVertical: spacing.medium,
      }}
      onPress={() => onOpen(item)}
    >
      <View style={{ flex: 1, minWidth: 0, gap: spacing.extraSmall }}>
        <Text
          ellipsizeMode="middle"
          numberOfLines={1}
          style={[typography.bodyLarge, { color: colors.onSurface }]}
        >
          {name}
        </Text>
        <BodyText>{detail}</BodyText>
      </View>
      {visual ? (
        <MediaImage
          uri={item.url}
          size="md"
          contentFit="cover"
          style={{ width: 56, height: 56, borderRadius: shape.medium }}
        />
      ) : null}
    </PressableSurface>
  );
});
