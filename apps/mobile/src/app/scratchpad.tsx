import { ConfirmDrawer } from "@/components/confirm-drawer";
import { PressableSurface } from "@/components/pressable-row";
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, Platform, StyleSheet, type TextInput, View } from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { scratchpadKey, type ScratchpadItem } from "@openpost/query-catalog";
import { BodyText, Button, EmptyState, Screen, TextField } from "@/components/ui";
import { DelayedQueryPlaceholder, QueryNotice } from "@/components/query-state";
import { DitherPanel } from "@/components/dither-panel";
import { dayKey } from "@/lib/format";
import { useWorkspaceCapabilities, useWorkspaceId, prefetchPublicationEditor } from "@/lib/queries";
import { getWorkspaceId } from "@/lib/api/token-store";
import {
  captureWorkspaceQueryScope,
  getQueryActorRevision,
  subscribeQueryActor,
  workspaceQueryScopeIsCurrent,
  queryActorScopeIsCurrent,
} from "@/lib/query-session";
import { invalidatePublicationData } from "@/lib/query-cache";
import {
  scratchpadInput,
  takeScratchpadEntry,
  sendScratchpadEntry,
  type ScratchpadInput,
} from "@/lib/scratchpad";
import { scratchpadOptions } from "@/lib/query-api";
import { writeScratchpad } from "@/lib/scratchpad-api";
import { useNativeTheme } from "@/theme";

export default function ScratchpadScreen() {
  const actor = useSyncExternalStore(subscribeQueryActor, getQueryActorRevision);
  const workspaceId = useWorkspaceId();
  const workspace = useWorkspaceCapabilities();
  return (
    <Screen safeTop={false}>
      {workspaceId && workspace?.can_edit ? (
        <Scratchpad key={actor + ":" + workspaceId} workspaceId={workspaceId} />
      ) : (
        <BodyText>Workspace editors and admins can use Ideas.</BodyText>
      )}
    </Screen>
  );
}

function Scratchpad({ workspaceId }: { workspaceId: string }) {
  const { entry } = useLocalSearchParams<{ entry?: string }>();
  const { colors, spacing } = useNativeTheme().manifest;
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const items = useQuery(scratchpadOptions(workspaceId));
  const list = useRef<FlatList<ScratchpadItem>>(null);
  const note = useRef<TextInput>(null);
  const [pendingDiscard, setPendingDiscard] = useState<(() => void) | null>(null);
  const [selected, setSelected] = useState<ScratchpadItem>();
  const [input, setInput] = useState(() => {
    const source = takeScratchpadEntry(workspaceId, entry);
    return {
      ...scratchpadInput(workspaceId),
      ...(source && "source_url" in source ? source : {}),
    };
  });
  const [sourceOpen, setSourceOpen] = useState(!!(input.source_url || input.source_excerpt));
  const [draftOpen, setDraftOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const original = scratchpadInput(workspaceId, selected);
  const dirty = (Object.keys(input) as (keyof ScratchpadInput)[]).some(
    (key) => !Array.isArray(input[key]) && input[key] !== original[key],
  );
  const idea = input.text?.trim();
  const linkedPostId = selected?.publication_id;
  const canSave = !!(
    input.text?.trim() ||
    input.source_url?.trim() ||
    input.source_excerpt?.trim() ||
    input.draft_text?.trim() ||
    input.media_ids?.length ||
    input.reference_ids?.length
  );
  const row = {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.small,
  } as const;
  const term = search.trim().toLowerCase();
  const matches = useMemo(
    () =>
      (items.data ?? []).filter(
        (item) =>
          !term ||
          [
            item.text,
            item.draft_text,
            item.source_author,
            item.source_url,
            item.source_excerpt,
            item.planned_date,
          ].some((value) => value.toLowerCase().includes(term)),
      ),
    [items.data, term],
  );

  const discard = useCallback(
    (proceed: () => void) => {
      if (!dirty) return proceed();
      setPendingDiscard(() => proceed);
    },
    [dirty],
  );
  usePreventRemove(dirty || busy, ({ data }) => {
    if (!busy) discard(() => navigation.dispatch(data.action));
  });

  const select = useCallback(
    (item?: ScratchpadItem) => {
      setSelected(item);
      setInput(scratchpadInput(workspaceId, item));
      setSourceOpen(!!(item?.source_url || item?.source_author || item?.source_excerpt));
      setDraftOpen(!!item?.draft_text);
      setPicking(false);
      setError("");
      list.current?.scrollToOffset({ offset: 0, animated: false });
    },
    [workspaceId],
  );
  function change(patch: Partial<ScratchpadInput>) {
    setInput((previous) => ({ ...previous, ...patch }));
    setError("");
  }
  function openDraft(id: string) {
    void prefetchPublicationEditor(queryClient, workspaceId, id);
    router.push({ pathname: "/publications/[id]/edit", params: { id } });
  }

  async function save(startDraft = false) {
    if (writing.current) return;
    writing.current = true;
    setBusy(true);
    setError("");
    const scope = captureWorkspaceQueryScope(workspaceId);
    const current = () => workspaceQueryScopeIsCurrent(scope, getWorkspaceId());
    const key = scratchpadKey(workspaceId);
    try {
      const result = await writeScratchpad(input, selected?.id, startDraft);
      if (!current()) return;
      await queryClient.cancelQueries({ queryKey: key });
      if (!current()) return;
      queryClient.setQueryData<ScratchpadItem[]>(
        key,
        (existing) => existing && [result, ...existing.filter((item) => item.id !== result.id)],
      );
      select(!startDraft && result.draft_text && !result.publication_id ? result : undefined);
      setSearch("");
      if (startDraft && result.publication_id) openDraft(result.publication_id);
    } catch (cause) {
      if (current())
        setError(cause instanceof Error ? cause.message : "Could not save your changes.");
    } finally {
      if (queryActorScopeIsCurrent(scope)) {
        void queryClient.invalidateQueries({ queryKey: key });
        if (startDraft)
          void invalidatePublicationData(queryClient, {
            workspaceId,
            activities: ["draft"],
          });
      }
      writing.current = false;
      setBusy(false);
    }
  }

  const editor = (
    <View style={{ gap: spacing.medium }}>
      <BodyText style={{ color: colors.onSurfaceVariant }}>
        Visible to Workspace editors and admins
      </BodyText>
      <DitherPanel style={{ gap: spacing.small }}>
        {sourceOpen ? (
          <>
            <TextField
              accessibilityLabel="Source author"
              placeholder="Original author"
              value={input.source_author}
              editable={!busy}
              onChangeText={(source_author) => change({ source_author })}
            />
            <TextField
              accessibilityLabel="Source quote"
              placeholder="Paste a quote"
              multiline
              value={input.source_excerpt}
              editable={!busy}
              onChangeText={(source_excerpt) => change({ source_excerpt })}
            />
            <TextField
              accessibilityLabel="Source link"
              placeholder="Paste a link"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              value={input.source_url}
              editable={!busy}
              onChangeText={(source_url) => change({ source_url })}
            />
          </>
        ) : null}
        {input.media_ids?.length ? (
          <BodyText>{input.media_ids.length} reference files</BodyText>
        ) : null}
        <TextField
          ref={note}
          multiline
          accessibilityLabel="Your note"
          placeholder={sourceOpen ? "What caught your eye?" : "Write a thought…"}
          value={input.text}
          editable={!busy}
          textAlignVertical="top"
          style={{ minHeight: 82 }}
          onChangeText={(text) => change({ text })}
        />
        {draftOpen && !selected?.publication_id ? (
          <>
            <BodyText>Only this text goes into the post draft.</BodyText>
            <TextField
              accessibilityLabel="Post draft"
              placeholder="Write the post in your own words…"
              multiline
              style={{ minHeight: 92 }}
              textAlignVertical="top"
              value={input.draft_text}
              editable={!busy}
              onChangeText={(draft_text) => change({ draft_text })}
            />
          </>
        ) : null}
        <View style={row}>
          {!sourceOpen ? (
            <Button
              title="Add source"
              intent="ordinary"
              disabled={busy}
              onPress={() => setSourceOpen(true)}
            />
          ) : null}
          <Button
            intent="ordinary"
            title={input.planned_date || "Plan a day"}
            disabled={busy}
            onPress={() => setPicking(!picking)}
          />
          {input.planned_date ? (
            <Button
              title="Clear date"
              intent="quiet"
              disabled={busy}
              onPress={() => {
                setPicking(false);
                change({ planned_date: "" });
              }}
            />
          ) : null}
          {!draftOpen && !selected?.publication_id ? (
            <Button
              title="Start draft"
              intent="ordinary"
              disabled={busy}
              onPress={() => setDraftOpen(true)}
            />
          ) : null}
        </View>
        {picking && !busy && Platform.OS === "ios" ? (
          <Button
            title="Today"
            intent="quiet"
            onPress={() => {
              change({ planned_date: dayKey(new Date()) });
              setPicking(false);
            }}
          />
        ) : null}
        {picking && !busy ? (
          <DateTimePicker
            mode="date"
            display={Platform.OS === "ios" ? "spinner" : "default"}
            value={input.planned_date ? new Date(input.planned_date + "T12:00:00") : new Date()}
            onChange={(event, date) => {
              if (Platform.OS !== "ios") setPicking(false);
              if (event.type === "set" && date) change({ planned_date: dayKey(date) });
            }}
          />
        ) : null}
        {picking || input.planned_date ? (
          <BodyText>This date is for planning only.</BodyText>
        ) : null}
        {error ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {error}
          </BodyText>
        ) : null}
        <View style={row}>
          {dirty ? (
            <Button
              title={selected ? "Save changes" : "Save note"}
              disabled={!canSave}
              loading={busy}
              onPress={() => void save()}
            />
          ) : null}
          {!dirty && linkedPostId ? (
            <Button title="Open post" disabled={busy} onPress={() => openDraft(linkedPostId)} />
          ) : null}
          {!dirty && selected?.draft_text.trim() && !selected.publication_id ? (
            <Button title="Create post draft" loading={busy} onPress={() => void save(true)} />
          ) : null}
          {idea ? (
            <Button
              title="Write with AI"
              icon="sparkles"
              intent="ordinary"
              disabled={busy}
              onPress={() => {
                const scratchpad = sendScratchpadEntry(workspaceId, {
                  idea,
                });
                router.push({ pathname: "/ideate", params: { scratchpad } });
              }}
            />
          ) : null}
          {selected || dirty || draftOpen || sourceOpen ? (
            <Button
              intent="quiet"
              title={dirty ? "Cancel" : "Done"}
              disabled={busy}
              onPress={() => discard(() => select())}
            />
          ) : null}
        </View>
      </DitherPanel>
      <TextField
        accessibilityLabel="Search Ideas"
        placeholder="Search notes and inspiration"
        value={search}
        onChangeText={setSearch}
      />
      {items.isError ? (
        <QueryNotice message="Could not load your ideas." retry={() => void items.refetch()} />
      ) : null}
      <DelayedQueryPlaceholder pending={items.isPending} shape="list" />
    </View>
  );
  const renderItem = useCallback(
    ({ item }: { item: ScratchpadItem }) => (
      <PressableSurface
        haptic="selection"
        accessibilityRole="button"
        disabled={busy}
        onPress={() => discard(() => select(item))}
        containerStyle={{
          borderTopWidth: StyleSheet.hairlineWidth,
          borderColor: colors.outlineVariant,
        }}
        style={{ gap: spacing.small, paddingTop: spacing.medium }}
      >
        <BodyText style={{ color: colors.onSurfaceVariant }}>
          {[
            item.planned_date,
            item.publication_id ? "Linked post" : item.draft_text ? "Draft text" : "",
            item.source_author ||
              item.source_url ||
              (item.source_excerpt || item.media_ids?.length ? "Inspiration" : "Note"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </BodyText>
        {item.source_excerpt ? (
          <BodyText numberOfLines={3}>“{item.source_excerpt}”</BodyText>
        ) : null}
        {item.text || item.draft_text ? (
          <BodyText numberOfLines={4}>{item.text || item.draft_text}</BodyText>
        ) : null}
      </PressableSurface>
    ),
    [
      busy,
      colors.onSurfaceVariant,
      colors.outlineVariant,
      discard,
      select,
      spacing.medium,
      spacing.small,
    ],
  );
  return (
    <>
      <FlatList
        ref={list}
        data={matches}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
        onRefresh={() => void items.refetch()}
        refreshing={items.isRefetching}
        contentContainerStyle={{ padding: spacing.large, gap: spacing.medium }}
        ListHeaderComponent={editor}
        ListEmptyComponent={
          items.data ? (
            <EmptyState
              title={term ? "No matches" : "Save your first thought"}
              action={
                term
                  ? { label: "Clear search", onPress: () => setSearch("") }
                  : !busy && !dirty
                    ? {
                        label: "Write a note",
                        icon: "add",
                        onPress: () => {
                          list.current?.scrollToOffset({
                            offset: 0,
                            animated: false,
                          });
                          note.current?.focus();
                        },
                      }
                    : undefined
              }
            />
          ) : null
        }
        renderItem={renderItem}
      />
      <ConfirmDrawer
        open={pendingDiscard !== null}
        title="Discard unsaved changes?"
        cancelLabel="Keep writing"
        confirmLabel="Discard"
        onConfirm={() => pendingDiscard?.()}
        onDismiss={() => setPendingDiscard(null)}
      />
    </>
  );
}
