import { mediaListInfiniteQueryOptions, type MediaListItem } from "@openpost/query-catalog";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Stack } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BottomDrawer } from "@/components/bottom-drawer";
import { MediaTile, UploadTile } from "@/components/media/media-tile";
import { MediaView } from "@/components/media/media-view";
import { gridLayout, mediaKind, type MediaKind } from "@/components/media/media-words";
import { useUploads, type Upload } from "@/components/media/use-uploads";
import { InitialQueryError, QueryNotice } from "@/components/query-state";
import { Segments } from "@/components/segments";
import { BodyText, Button, EmptyState, IconButton, Screen, TextField } from "@/components/ui";
import { mobileMediaAPI } from "@/lib/inbox/api";
import { useWorkspaceCapabilities, useWorkspaceId } from "@/lib/queries";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

const PAGE = 60;
const GAP = 2;
const TYPING_PAUSE_MS = 300;
const KINDS = [
  { value: "", label: "All" },
  { value: "image", label: "Images" },
  { value: "video", label: "Video" },
  { value: "audio", label: "Audio" },
] as const satisfies readonly { value: MediaKind; label: string }[];

const NONE = { image: "No images", video: "No videos", audio: "No audio" } as const;

type Cell = { key: string; item: MediaListItem } | { key: string; upload: Upload };
const cellKey = (cell: Cell) => cell.key;

export default function MediaScreen() {
  const workspaceId = useWorkspaceId() ?? "";
  return <MediaLibrary key={workspaceId} workspaceId={workspaceId} />;
}

function MediaLibrary({ workspaceId }: { workspaceId: string }) {
  const { colors, spacing } = useNativeTheme().manifest;
  const canEdit = Boolean(useWorkspaceCapabilities()?.can_edit);
  const insets = useSafeAreaInsets();
  const { columns, tile } = gridLayout(useWindowDimensions().width, GAP);
  const [kind, setKind] = useState<MediaKind>("");
  const [searching, setSearching] = useState(false);
  const [words, setWords] = useState("");
  const [search, setSearch] = useState("");
  const [opened, setOpened] = useState<MediaListItem | null>(null);
  const [failed, setFailed] = useState<Upload | null>(null);
  const { drop, error, pick, retry, uploads } = useUploads(workspaceId);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(words.trim()), TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [words]);
  const media = useInfiniteQuery(
    mediaListInfiniteQueryOptions(mobileMediaAPI, workspaceId, {
      search,
      type: kind,
      limit: PAGE,
      lifecycle: "library",
    }),
  );
  const pullRefresh = usePullRefresh(media);
  const { data, fetchNextPage, hasNextPage, isFetchingNextPage } = media;

  const cells = useMemo<Cell[]>(() => {
    const files = new Map<string, MediaListItem>();
    // Something added while scrolling moves the pages along, so a file can arrive twice.
    for (const page of data?.pages ?? [])
      for (const item of page.media ?? []) files.set(item.id, item);
    const sending = search
      ? []
      : uploads.filter(({ file }) => !kind || mediaKind(file.mimeType) === kind);
    return [
      ...sending.map((upload) => ({ key: upload.file.localId, upload })),
      ...[...files.values()].map((item) => ({ key: item.id, item })),
    ];
  }, [data, kind, search, uploads]);

  const renderCell = useCallback(
    ({ item: cell }: { item: Cell }) =>
      "item" in cell ? (
        <MediaTile item={cell.item} onOpen={setOpened} size={tile} />
      ) : (
        <UploadTile upload={cell.upload} onOpen={setFailed} size={tile} />
      ),
    [tile],
  );
  function closeSearch() {
    setSearching(false);
    setWords("");
    setSearch("");
  }

  return (
    <Screen safeTop={false} style={{ maxWidth: undefined }}>
      <Stack.Screen
        options={{
          headerRight: () => (
            <View style={{ flexDirection: "row" }}>
              <IconButton
                label={searching ? "Close search" : "Search media"}
                role={searching ? "close" : "search"}
                onPress={searching ? closeSearch : () => setSearching(true)}
              />
              {canEdit ? (
                <IconButton label="Add photos or video" role="add" onPress={() => void pick()} />
              ) : null}
            </View>
          ),
        }}
      />
      <FlatList
        key={columns}
        data={cells}
        keyExtractor={cellKey}
        numColumns={columns}
        columnWrapperStyle={{ gap: GAP }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ gap: GAP, paddingBottom: insets.bottom + spacing.large }}
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        windowSize={7}
        onEndReachedThreshold={1.5}
        onEndReached={() => {
          if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
        }}
        refreshControl={<RefreshControl {...pullRefresh} tintColor={colors.onSurfaceVariant} />}
        renderItem={renderCell}
        keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View
            style={{
              gap: spacing.medium,
              paddingBottom: spacing.medium,
              paddingHorizontal: spacing.large,
              paddingTop: spacing.small,
            }}
          >
            {searching ? (
              <TextField
                accessibilityLabel="Search media"
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
                clearButtonMode="while-editing"
                onChangeText={setWords}
                placeholder="Name or description"
                returnKeyType="search"
                value={words}
              />
            ) : null}
            <Segments values={KINDS} selected={kind} onSelect={setKind} />
            {error ? (
              <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
                {error}
              </BodyText>
            ) : null}
            {media.isError && data ? (
              <QueryNotice
                message="Could not refresh your media."
                retry={() => void media.refetch()}
              />
            ) : media.isError ? (
              <InitialQueryError
                title="Could not load your media"
                message={
                  media.error instanceof Error
                    ? media.error.message
                    : "Check your connection and try again."
                }
                retry={() => void media.refetch()}
              />
            ) : media.fetchStatus === "paused" ? (
              <QueryNotice
                message={
                  data ? "You are offline. Media may be out of date." : "Waiting for a connection."
                }
                offline
              />
            ) : null}
          </View>
        }
        ListEmptyComponent={
          media.isPending ? (
            <EmptyGrid columns={columns} tile={tile} />
          ) : media.isError ? null : search || kind ? (
            <EmptyState
              iconRole="search"
              title={search || !kind ? "No matches" : NONE[kind]}
              action={{
                label: "Show all media",
                onPress: () => {
                  closeSearch();
                  setKind("");
                },
              }}
            />
          ) : (
            <EmptyState
              iconRole="videoProjects"
              title="No media yet"
              action={
                canEdit
                  ? {
                      icon: "add",
                      intent: "focal",
                      label: "Add photos or video",
                      onPress: () => void pick(),
                    }
                  : undefined
              }
            />
          )
        }
        ListFooterComponent={
          isFetchingNextPage ? (
            <ActivityIndicator
              color={colors.onSurfaceVariant}
              style={{ paddingVertical: spacing.large }}
            />
          ) : null
        }
      />
      {opened ? (
        <MediaView
          key={opened.id}
          item={opened}
          workspaceId={workspaceId}
          onClose={() => setOpened(null)}
        />
      ) : null}
      {failed ? (
        <BottomDrawer compact open title="Not uploaded" onDismiss={() => setFailed(null)}>
          <BodyText selectable style={{ color: colors.onSurface }}>
            {failed.file.filename}
          </BodyText>
          <BodyText accessibilityRole="alert">{failed.problem}</BodyText>
          <View style={{ gap: spacing.small }}>
            <Button
              title="Try again"
              intent="focal"
              onPress={() => {
                retry(failed);
                setFailed(null);
              }}
            />
            <Button
              title="Remove"
              intent="quiet"
              onPress={() => {
                drop(failed.file.localId);
                setFailed(null);
              }}
            />
          </View>
        </BottomDrawer>
      ) : null}
    </Screen>
  );
}

/** The grid in its final shape while the first page is on its way. */
function EmptyGrid({ columns, tile }: { columns: number; tile: number }) {
  const { colors } = useNativeTheme().manifest;
  return (
    <View
      accessible
      accessibilityLabel="Loading media"
      accessibilityRole="progressbar"
      accessibilityState={{ busy: true }}
      style={{ flexDirection: "row", flexWrap: "wrap", gap: GAP }}
    >
      {Array.from({ length: columns * 4 }, (_, index) => (
        <View
          key={index}
          style={{
            backgroundColor: colors.surfaceContainer,
            height: tile,
            opacity: 0.6,
            // A hair less than its share, so rounding never wraps the last one.
            width: tile - 0.1,
          }}
        />
      ))}
    </View>
  );
}
