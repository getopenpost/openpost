import type { TrackedLink } from "@openpost/query-catalog";
import { Stack } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { FlatList, RefreshControl, View } from "react-native";

import { countLabel, metricNumber } from "@/components/analytics-results";
import { Figure, Trend } from "@/components/figure";
import { LinkReport, linksUnsupported } from "@/components/link-report";
import { LinkCard } from "@/components/links/link-card";
import { NewLinkDrawer } from "@/components/links/new-link-drawer";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { Segments } from "@/components/segments";
import { BodyText, Button, EmptyState, IconButton, Screen, TextField } from "@/components/ui";
import {
  useAccounts,
  useLinkLibrary,
  useLinkReport,
  useWorkspaceCapabilities,
  useWorkspaceId,
} from "@/lib/queries";
import { changeShare } from "@/lib/today-view";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

const PAGE = 50;
const MAX_LINKS = 200;
/** A shorter list fits on the screen, so searching it would only add a row of controls. */
const SEARCH_FROM = 8;
const NO_LINKS: TrackedLink[] = [];

export default function LinksScreen() {
  const workspaceId = useWorkspaceId();
  return <Links key={workspaceId} />;
}

function Links() {
  const { colors, spacing } = useNativeTheme().manifest;
  const canEdit = Boolean(useWorkspaceCapabilities()?.can_edit);
  const accounts = useAccounts();
  const [view, setView] = useState<"links" | "clicks">("links");
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(search.trim());
      setLimit(PAGE);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);
  const query = useLinkLibrary({ q, limit });
  const pullRefresh = usePullRefresh(query);
  const library = query.data;
  const unsupported = !library && linksUnsupported(query.error);
  const retry = () => void query.refetch();
  const showLinks = view === "links" && !unsupported;
  const rows = showLinks ? (library?.links ?? NO_LINKS) : NO_LINKS;

  const most = Math.max(0, ...rows.map(({ clicks }) => clicks));
  const renderLink = useCallback(
    ({ item }: { item: TrackedLink }) => <LinkCard link={item} most={most} />,
    [most],
  );

  const header = unsupported ? (
    <EmptyState
      iconRole="link"
      title="Links need a newer server"
      body="Update OpenPost on this server to track clicks."
    />
  ) : (
    <View style={{ gap: spacing.large, paddingBottom: showLinks ? spacing.medium : 0 }}>
      <Segments
        values={[
          { value: "links", label: "Links" },
          { value: "clicks", label: "Clicks" },
        ]}
        selected={view}
        onSelect={setView}
      />
      {view === "clicks" ? (
        <LinkReport accounts={accounts.data ?? []} />
      ) : (
        <>
          {(library?.total ?? 0) > SEARCH_FROM || search || q ? (
            <TextField
              value={search}
              onChangeText={setSearch}
              accessibilityLabel="Search links"
              placeholder="Search links"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              clearButtonMode="while-editing"
            />
          ) : null}
          <DelayedQueryPlaceholder
            pending={!library && query.isPending}
            shape="list"
            offline={query.fetchStatus === "paused"}
          />
          {query.isError ? (
            library ? (
              <QueryNotice
                message="Could not refresh links. Saved links remain visible."
                retry={retry}
              />
            ) : (
              <InitialQueryError
                title="Could not load links"
                message={query.error instanceof Error ? query.error.message : "Try again."}
                retry={retry}
              />
            )
          ) : null}
          {library && query.fetchStatus === "paused" ? (
            <QueryNotice message="You are offline. Saved links remain visible." offline />
          ) : null}
          {library && !library.links.length ? (
            <EmptyState
              iconRole="link"
              title={q ? "No matching links" : "No links yet"}
              action={
                q
                  ? { label: "Clear search", onPress: () => setSearch("") }
                  : canEdit
                    ? { label: "New link", icon: "add", onPress: () => setCreating(true) }
                    : undefined
              }
            />
          ) : null}
          {library?.links.length && !q ? <MonthClicks /> : null}
        </>
      )}
    </View>
  );

  return (
    <Screen safeTop={false}>
      <Stack.Screen
        options={{
          headerRight:
            canEdit && library
              ? () => <IconButton label="New link" role="add" onPress={() => setCreating(true)} />
              : undefined,
        }}
      />
      <FlatList
        data={rows}
        keyExtractor={linkKey}
        renderItem={renderLink}
        ItemSeparatorComponent={Gap}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
        contentContainerStyle={{
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge,
        }}
        refreshControl={<RefreshControl {...pullRefresh} tintColor={colors.onSurfaceVariant} />}
        ListHeaderComponent={header}
        ListFooterComponent={
          showLinks && library && library.links.length < library.total ? (
            <View style={{ paddingTop: spacing.medium }}>
              {limit < MAX_LINKS ? (
                <Button
                  title="More links"
                  intent="ordinary"
                  loading={query.isPlaceholderData}
                  onPress={() => setLimit((current) => Math.min(MAX_LINKS, current + PAGE))}
                />
              ) : (
                <BodyText>
                  Showing {library.links.length} of {library.total}. Search to find the rest.
                </BodyText>
              )}
            </View>
          ) : null
        }
      />
      {creating && canEdit ? (
        <NewLinkDrawer library={library} onDismiss={() => setCreating(false)} />
      ) : null}
    </Screen>
  );
}

const linkKey = (link: TrackedLink) => link.id;
const Gap = () => <View style={{ height: 10 }} />;

/** Every click of the period the list counts, above the links that share them. */
function MonthClicks() {
  const report = useLinkReport({ days: 30 }).data;
  const clicks = report?.clicks ?? 0;
  return (
    <View
      style={{
        alignItems: "flex-end",
        flexDirection: "row",
        gap: 8,
        justifyContent: "space-between",
        minHeight: 48,
        paddingHorizontal: 6,
      }}
    >
      {report ? (
        <>
          <View style={{ flexShrink: 1 }}>
            <Figure
              value={metricNumber(clicks)}
              unit={`${clicks === 1 ? "click" : "clicks"} in 30 days`}
              accessibilityLabel={`${countLabel(clicks, "click", metricNumber)} in 30 days`}
            />
          </View>
          <View style={{ paddingBottom: 8 }}>
            <Trend change={changeShare(clicks, report.previous_clicks)} />
          </View>
        </>
      ) : null}
    </View>
  );
}
