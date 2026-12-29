import { PressableSurface } from "@/components/pressable-row";
import type { TrackedLink } from "@openpost/query-catalog";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";

import { countLabel, metricNumber } from "@/components/analytics-results";
import { BottomDrawer } from "@/components/bottom-drawer";
import { CopyLinkButton } from "@/components/copy-link-button";
import { LinkReport, linksUnsupported } from "@/components/link-report";
import { NativeText as Text } from "@/components/native-text";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { Segments } from "@/components/segments";
import { BodyText, Button, ContentTitle, EmptyState, Screen, TextField } from "@/components/ui";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import {
  useAccounts,
  useLinkLibrary,
  useWorkspaceCapabilities,
  useWorkspaceId,
} from "@/lib/queries";
import {
  linkDomains,
  linkEligibility,
  linksRemaining,
  linkState,
  shortLinkLabel,
} from "@/lib/tracked-links";
import { captureLinkScope, useCreateLinks } from "@/lib/use-create-links";
import { useNativeTheme } from "@/theme";

const PAGE = 50;
const MAX_LINKS = 200;
const STATE_LABEL = { active: "", paused: "Paused", expired: "Expired", archived: "Archived" };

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
  const library = query.data;
  const unsupported = !library && linksUnsupported(query.error);
  const retry = () => void query.refetch();
  return (
    <Screen safeTop={false}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          gap: spacing.large,
          padding: spacing.large,
          paddingBottom: spacing.doubleExtraLarge,
        }}
        refreshControl={
          <RefreshControl
            refreshing={view === "links" && query.isRefetching && !query.isPlaceholderData}
            onRefresh={retry}
            tintColor={colors.onSurfaceVariant}
          />
        }
      >
        {unsupported ? (
          <EmptyState
            iconRole="link"
            title="Links need a newer server"
            body="Update OpenPost on this server to track clicks."
          />
        ) : (
          <>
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
                {canEdit && (!library || library.links.length > 0 || q) ? (
                  <Button
                    title="New link"
                    icon="add"
                    disabled={!library}
                    onPress={() => setCreating(true)}
                  />
                ) : null}
                {library?.total || search || q ? (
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
                        ? {
                            label: "Clear search",
                            onPress: () => setSearch(""),
                          }
                        : canEdit
                          ? {
                              label: "New link",
                              icon: "add",
                              onPress: () => setCreating(true),
                            }
                          : undefined
                    }
                  />
                ) : null}
                <View>
                  {library?.links.map((link) => (
                    <LinkRow key={link.id} link={link} />
                  ))}
                </View>
                {library && library.links.length < library.total ? (
                  limit < MAX_LINKS ? (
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
                  )
                ) : null}
              </>
            )}
          </>
        )}
      </ScrollView>
      {creating && canEdit ? (
        <NewLinkDrawer library={library} onDismiss={() => setCreating(false)} />
      ) : null}
    </Screen>
  );
}

function LinkRow({ link }: { link: TrackedLink }) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const name = link.title || shortLinkLabel(link.short_url);
  const clicks = countLabel(link.clicks, "click", metricNumber);
  const state = STATE_LABEL[linkState(link)];
  return (
    <PressableSurface
      accessibilityRole="button"
      accessibilityLabel={[name, link.destination, `${clicks} in 30 days`, state]
        .filter(Boolean)
        .join(", ")}
      accessibilityHint="Opens the click report"
      onPress={() => router.push({ pathname: "/links/[id]", params: { id: link.id } })}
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
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={[typography.titleMedium, { color: colors.onSurface }]}>
          {name}
        </Text>
        <BodyText numberOfLines={1}>{shortLinkLabel(link.destination)}</BodyText>
      </View>
      <View style={{ alignItems: "flex-end", maxWidth: "45%" }}>
        <Text style={[typography.labelLarge, { color: colors.onSurface }]}>{clicks}</Text>
        <BodyText>{state || "30 days"}</BodyText>
      </View>
    </PressableSurface>
  );
}

function NewLinkDrawer({
  library,
  onDismiss,
}: {
  library: ReturnType<typeof useLinkLibrary>["data"];
  onDismiss: () => void;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const create = useCreateLinks();
  const domains = linkDomains(library);
  const [destination, setDestination] = useState("");
  const [title, setTitle] = useState("");
  const [domain, setDomain] = useState(domains[0] ?? "");
  const [created, setCreated] = useState<TrackedLink | null>(null);
  const entered = destination.trim();
  const url = !entered || /^[a-z][a-z\d+.-]*:/i.test(entered) ? entered : `https://${entered}`;
  const valid = linkEligibility(url, []) !== "blocked";
  const full = linksRemaining(library) === 0;

  function submit() {
    if (create.isPending || !valid || !domain || full) return;
    create.mutate(
      {
        scope: captureLinkScope(),
        links: [{ destination: url, domain, ...(title.trim() ? { title: title.trim() } : {}) }],
      },
      {
        onSuccess: ([link]) => {
          setCreated(link);
          void successHaptic();
        },
        onError: () => void errorHaptic(),
      },
    );
  }

  return (
    <BottomDrawer open title={created ? "Link ready" : "New link"} onDismiss={onDismiss}>
      {created ? (
        <View style={{ gap: spacing.medium }}>
          <ContentTitle selectable accessibilityLiveRegion="polite">
            {shortLinkLabel(created.short_url)}
          </ContentTitle>
          <BodyText numberOfLines={2}>{created.destination}</BodyText>
          <CopyLinkButton url={created.short_url} intent="primary" />
          <Button title="Done" intent="quiet" onPress={onDismiss} />
        </View>
      ) : !domains.length ? (
        <BodyText>No link domain is ready. Set one up in Settings on the web.</BodyText>
      ) : (
        <View style={{ gap: spacing.medium }}>
          <View style={{ gap: spacing.extraSmall }}>
            <BodyText>Destination</BodyText>
            <TextField
              value={destination}
              onChangeText={setDestination}
              accessibilityLabel="Destination"
              placeholder="https://example.com/launch"
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              keyboardType="url"
              textContentType="URL"
              editable={!create.isPending}
            />
            {entered && !valid ? (
              <BodyText style={{ color: colors.error }}>Enter a public web address.</BodyText>
            ) : null}
          </View>
          <View style={{ gap: spacing.extraSmall }}>
            <BodyText>Name (optional)</BodyText>
            <TextField
              value={title}
              onChangeText={setTitle}
              accessibilityLabel="Name, optional"
              returnKeyType="done"
              onSubmitEditing={submit}
              editable={!create.isPending}
            />
          </View>
          {domains.length > 1 ? (
            <View style={{ gap: spacing.extraSmall }}>
              <BodyText>Domain</BodyText>
              <Segments
                values={domains.map((value) => ({ value, label: value }))}
                selected={domain}
                onSelect={setDomain}
              />
            </View>
          ) : null}
          {full ? <BodyText>You have used every new link in this month’s plan.</BodyText> : null}
          {create.error ? (
            <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
              {create.error.message}
            </BodyText>
          ) : null}
          <Button
            title="Create link"
            onPress={submit}
            loading={create.isPending}
            disabled={!valid || full}
          />
        </View>
      )}
    </BottomDrawer>
  );
}
