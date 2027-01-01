import { BottomDrawer } from "@/components/bottom-drawer";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { PressableSurface } from "@/components/pressable-row";
import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FlatList, Keyboard, Platform, StyleSheet, type TextInput, View } from "react-native";
import DateTimePicker from "@react-native-community/datetimepicker";
import { router, Stack, useLocalSearchParams, useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { scratchpadKey, type ScratchpadItem } from "@openpost/query-catalog";
import { NativeText as Text } from "@/components/native-text";
import { BodyText, Button, EmptyState, IconButton, Screen, TextField } from "@/components/ui";
import { DelayedQueryPlaceholder, QueryNotice } from "@/components/query-state";
import { DitherPanel } from "@/components/dither-panel";
import { dayKey, dayTitle } from "@/lib/format";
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
import { startScratchpadDraft, writeScratchpad } from "@/lib/scratchpad-api";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

/** A shorter list fits on the screen, so searching it would only add a row of controls. */
const SEARCH_FROM = 8;
const ideaKey = (item: ScratchpadItem) => item.id;
const plannedDay = (day: string) => dayTitle(new Date(`${day}T12:00:00`));

export default function ScratchpadScreen() {
  const actor = useSyncExternalStore(subscribeQueryActor, getQueryActorRevision);
  const workspaceId = useWorkspaceId();
  const workspace = useWorkspaceCapabilities();
  return (
    <Screen safeTop={false}>
      {workspaceId && workspace?.can_edit ? (
        <Scratchpad key={actor + ":" + workspaceId} workspaceId={workspaceId} />
      ) : (
        <EmptyState title="Editors and admins can use Ideas" />
      )}
    </Screen>
  );
}

function Scratchpad({ workspaceId }: { workspaceId: string }) {
  const { entry } = useLocalSearchParams<{ entry?: string }>();
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const items = useQuery(scratchpadOptions(workspaceId));
  const pullRefresh = usePullRefresh(items);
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
  const canDraft = (dirty || Boolean(selected)) && !draftOpen && !linkedPostId;
  const plainField = [
    typography.bodyLarge,
    {
      backgroundColor: "transparent",
      borderColor: "transparent",
      paddingHorizontal: spacing.extraSmall,
    },
  ];
  const fieldLine = [
    plainField,
    { borderRadius: 0, borderBottomColor: colors.outlineVariant, borderBottomWidth: 1 },
  ];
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
    Keyboard.dismiss();
    setBusy(true);
    setError("");
    const scope = captureWorkspaceQueryScope(workspaceId);
    const current = () => workspaceQueryScopeIsCurrent(scope, getWorkspaceId());
    const key = scratchpadKey(workspaceId);
    try {
      const show = async (item: ScratchpadItem) => {
        await queryClient.cancelQueries({ queryKey: key });
        if (!current()) return;
        queryClient.setQueryData<ScratchpadItem[]>(
          key,
          (existing) => existing && [item, ...existing.filter(({ id }) => id !== item.id)],
        );
      };
      let result = selected;
      if (dirty || !result) {
        result = await writeScratchpad(input, selected?.id);
        if (!current()) return;
        await show(result);
      }
      if (startDraft) {
        // The idea is saved by now, so trying again must not save it twice.
        select(result);
        result = await startScratchpadDraft(result);
        if (!current()) return;
        await show(result);
      }
      if (!current()) return;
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
    <View style={{ gap: spacing.medium, paddingBottom: spacing.small }}>
      <DitherPanel>
        {sourceOpen ? (
          <>
            <TextField
              accessibilityLabel="Source author"
              style={fieldLine}
              placeholder="Original author"
              value={input.source_author}
              editable={!busy}
              onChangeText={(source_author) => change({ source_author })}
            />
            <TextField
              accessibilityLabel="Source quote"
              style={fieldLine}
              placeholder="Paste a quote"
              multiline
              value={input.source_excerpt}
              editable={!busy}
              onChangeText={(source_excerpt) => change({ source_excerpt })}
            />
            <TextField
              accessibilityLabel="Source link"
              style={fieldLine}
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
          <BodyText>
            {input.media_ids.length} reference {input.media_ids.length === 1 ? "file" : "files"}
          </BodyText>
        ) : null}
        <TextField
          ref={note}
          multiline
          accessibilityLabel="Your note"
          placeholder={sourceOpen ? "What caught your eye?" : "Write down a thought"}
          value={input.text}
          editable={!busy}
          textAlignVertical="top"
          style={[plainField, { minHeight: 88, paddingTop: spacing.small }]}
          onChangeText={(text) => change({ text })}
        />
        {draftOpen && !selected?.publication_id ? (
          <>
            <View
              style={{ height: StyleSheet.hairlineWidth, backgroundColor: colors.outlineVariant }}
            />
            <BodyText>Only this text goes into the post draft.</BodyText>
            <TextField
              accessibilityLabel="Post draft"
              placeholder="Write the post in your own words"
              multiline
              style={[plainField, { minHeight: 92, paddingTop: spacing.small }]}
              textAlignVertical="top"
              value={input.draft_text}
              editable={!busy}
              onChangeText={(draft_text) => change({ draft_text })}
            />
          </>
        ) : null}
        {input.planned_date ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: spacing.small }}>
            <BodyText style={{ flex: 1, color: colors.onSurface }}>
              Planned for {plannedDay(input.planned_date).replace(/^To/, "to")}
            </BodyText>
            <IconButton
              label="Clear date"
              role="close"
              disabled={busy}
              onPress={() => {
                setPicking(false);
                change({ planned_date: "" });
              }}
            />
          </View>
        ) : null}
        {error ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {error}
          </BodyText>
        ) : null}
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            alignItems: "center",
            gap: spacing.small,
          }}
        >
          <View style={{ flexDirection: "row", flexGrow: 1 }}>
            {!sourceOpen ? (
              <Button
                title="Add source"
                intent="quiet"
                style={{ paddingHorizontal: spacing.small }}
                disabled={busy}
                onPress={() => setSourceOpen(true)}
              />
            ) : null}
            <Button
              title={input.planned_date ? "Change day" : "Plan a day"}
              intent="quiet"
              style={{ paddingHorizontal: spacing.small }}
              disabled={busy}
              onPress={() => {
                Keyboard.dismiss();
                setPicking(true);
              }}
            />
          </View>
          {!dirty && linkedPostId ? (
            <Button
              title="Open post"
              intent="focal"
              disabled={busy}
              onPress={() => openDraft(linkedPostId)}
            />
          ) : !linkedPostId && input.draft_text?.trim() ? (
            <>
              {dirty ? (
                <Button
                  title="Save"
                  intent="ordinary"
                  disabled={busy}
                  onPress={() => void save()}
                />
              ) : null}
              <Button
                title="Create post draft"
                intent="focal"
                loading={busy}
                onPress={() => void save(true)}
              />
            </>
          ) : dirty || !selected ? (
            <Button
              title="Save"
              intent="focal"
              disabled={!dirty || !canSave}
              loading={busy}
              onPress={() => void save()}
            />
          ) : null}
        </View>
      </DitherPanel>
      {canDraft || idea ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: spacing.small }}>
          {canDraft ? (
            <Button
              title="Start draft"
              intent="ordinary"
              disabled={busy}
              onPress={() => {
                // A note beside someone's quote is a reaction to it, not the post.
                if (!input.draft_text && !input.source_excerpt) change({ draft_text: input.text });
                setDraftOpen(true);
              }}
            />
          ) : null}
          {idea ? (
            <Button
              title="Write with AI"
              icon="sparkles"
              intent="ordinary"
              disabled={busy}
              onPress={() => {
                const scratchpad = sendScratchpadEntry(workspaceId, { idea });
                router.push({ pathname: "/ideate", params: { scratchpad } });
              }}
            />
          ) : null}
        </View>
      ) : null}
      {dirty ? <BodyText>Workspace editors and admins can see saved ideas.</BodyText> : null}
      {(items.data?.length ?? 0) > SEARCH_FROM || search ? (
        <TextField
          accessibilityLabel="Search Ideas"
          placeholder="Search ideas"
          value={search}
          onChangeText={setSearch}
          autoCorrect={false}
          returnKeyType="search"
          clearButtonMode="while-editing"
        />
      ) : null}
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
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.outlineVariant,
        }}
        style={{ gap: spacing.extraSmall, minHeight: 64, paddingVertical: spacing.medium }}
      >
        <IdeaText item={item} />
      </PressableSurface>
    ),
    [busy, colors.outlineVariant, discard, select, spacing.extraSmall, spacing.medium],
  );
  const editing = Boolean(selected) || dirty || draftOpen || sourceOpen;
  const pickedDate = input.planned_date ? new Date(input.planned_date + "T12:00:00") : new Date();
  return (
    <>
      <Stack.Screen
        options={{
          headerRight: editing
            ? () => (
                <Button
                  intent="quiet"
                  title={dirty ? "Cancel" : "Done"}
                  disabled={busy}
                  style={{ paddingHorizontal: spacing.small }}
                  onPress={() => discard(() => select())}
                />
              )
            : undefined,
        }}
      />
      <FlatList
        ref={list}
        data={matches}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
        {...pullRefresh}
        keyExtractor={ideaKey}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge,
        }}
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
      {picking && Platform.OS !== "ios" ? (
        <DateTimePicker
          mode="date"
          value={pickedDate}
          onChange={(event, date) => {
            setPicking(false);
            if (event.type === "set" && date) change({ planned_date: dayKey(date) });
          }}
        />
      ) : null}
      {Platform.OS === "ios" ? (
        <BottomDrawer
          compact
          open={picking && !busy}
          title="Plan a day"
          onDismiss={() => setPicking(false)}
        >
          <BodyText>A reminder for you. Nothing is scheduled.</BodyText>
          <DateTimePicker
            mode="date"
            display="spinner"
            value={pickedDate}
            onChange={(event, date) => {
              if (event.type === "set" && date) change({ planned_date: dayKey(date) });
            }}
          />
          <Button
            title={input.planned_date ? "Done" : "Plan for today"}
            intent="focal"
            onPress={() => {
              if (!input.planned_date) change({ planned_date: dayKey(new Date()) });
              setPicking(false);
            }}
          />
        </BottomDrawer>
      ) : null}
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

/** The idea first; the line below it appears only when there is something to add. */
function IdeaText({ item }: { item: ScratchpadItem }) {
  const { colors, typography } = useNativeTheme().manifest;
  const quote = item.source_excerpt ? `“${item.source_excerpt}”` : "";
  const main = item.text || item.draft_text || quote || item.source_url || item.source_author;
  const files = item.media_ids?.length ?? 0;
  const detail = [
    item.planned_date && plannedDay(item.planned_date),
    item.publication_id ? "Linked post" : item.draft_text && item.text ? "Draft text" : "",
    [item.source_author, item.source_url].find((source) => source && source !== main),
    files && `${files} reference ${files === 1 ? "file" : "files"}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <Text numberOfLines={3} style={[typography.bodyLarge, { color: colors.onSurface }]}>
        {main || "Untitled idea"}
      </Text>
      {quote && main !== quote ? <BodyText numberOfLines={2}>{quote}</BodyText> : null}
      {detail ? <BodyText numberOfLines={1}>{detail}</BodyText> : null}
    </>
  );
}
