import type { ScratchpadItem } from "@openpost/query-catalog";
import { useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams, useNavigation } from "expo-router";
import { usePreventRemove } from "expo-router/react-navigation";
import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { FlatList, Keyboard, RefreshControl, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ConfirmDrawer } from "@/components/confirm-drawer";
import { IdeaCapture } from "@/components/ideas/idea-capture";
import { IdeaCard } from "@/components/ideas/idea-card";
import { IdeaEditor } from "@/components/ideas/idea-editor";
import { ideaChanged, ideaCopy, ideaIsLinked, matchingIdeas } from "@/components/ideas/idea-words";
import { useIdeas } from "@/components/ideas/use-ideas";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { SwipeAction } from "@/components/swipe-action";
import { EmptyState, IconButton, Screen, TextField } from "@/components/ui";
import { UndoBar } from "@/components/undo-bar";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import { prefetchPublicationEditor, useWorkspaceCapabilities, useWorkspaceId } from "@/lib/queries";
import { getQueryActorRevision, subscribeQueryActor } from "@/lib/query-session";
import {
  scratchpadInput,
  sendScratchpadEntry,
  takeScratchpadEntry,
  type ScratchpadInput,
} from "@/lib/scratchpad";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

/** A shorter list fits on the screen, so searching it would only add a control. */
const SEARCH_FROM = 8;
const ideaKey = (item: ScratchpadItem) => item.id;

/** The idea being edited. A new one, such as something shared to the app, has no `item` yet. */
type Editing = { item?: ScratchpadItem; input: ScratchpadInput };

export default function ScratchpadScreen() {
  const actor = useSyncExternalStore(subscribeQueryActor, getQueryActorRevision);
  const workspaceId = useWorkspaceId();
  const workspace = useWorkspaceCapabilities();
  return (
    <Screen safeTop={false}>
      {workspaceId && workspace?.can_edit ? (
        <Ideas key={actor + ":" + workspaceId} workspaceId={workspaceId} />
      ) : (
        <EmptyState title="Editors and admins can use Ideas" />
      )}
    </Screen>
  );
}

function Ideas({ workspaceId }: { workspaceId: string }) {
  const { entry } = useLocalSearchParams<{ entry?: string }>();
  const { colors, spacing } = useNativeTheme().manifest;
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const ideas = useIdeas(workspaceId);
  const { busy, items, query } = ideas;
  const pullRefresh = usePullRefresh(query);
  const [editing, setEditing] = useState<Editing | null>(() => {
    const source = takeScratchpadEntry(workspaceId, entry);
    return source && "source_url" in source
      ? { input: { ...scratchpadInput(workspaceId), ...source } }
      : null;
  });
  const [thought, setThought] = useState("");
  // Coming back from an idea is for reading the list, so the keyboard stays away.
  const [arriving, setArriving] = useState(true);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [removed, setRemoved] = useState<ScratchpadInput | null>(null);
  const [discarding, setDiscarding] = useState<(() => void) | null>(null);
  const [deleting, setDeleting] = useState<ScratchpadItem | null>(null);
  const shown = useMemo(() => matchingIdeas(items, search), [items, search]);

  const edited = editing
    ? ideaChanged(editing.input, scratchpadInput(workspaceId, editing.item))
    : false;
  const dirty = editing ? edited : Boolean(thought.trim());
  const latest = editing?.item && items.find(({ id }) => id === editing.item?.id);
  const outdated = latest && latest.revision > (editing?.item?.revision ?? 0) ? latest : undefined;
  // Nothing was typed here, so the newer words simply take their place.
  if (outdated && !edited && !busy)
    setEditing({ item: outdated, input: scratchpadInput(workspaceId, outdated) });

  function leaveSafely(proceed: () => void) {
    if (dirty) setDiscarding(() => proceed);
    else proceed();
  }
  function close() {
    setEditing(null);
    setError("");
  }
  usePreventRemove(Boolean(editing) || dirty || busy, ({ data }) => {
    if (busy) return;
    // Back from an idea goes to the list, and something shared goes back to where it came from.
    leaveSafely(editing ? close : () => navigation.dispatch(data.action));
  });

  function report(problem: string) {
    setError(problem);
    if (problem) void errorHaptic();
  }
  function openPost(id: string) {
    void prefetchPublicationEditor(queryClient, workspaceId, id);
    router.push({ pathname: "/publications/[id]/edit", params: { id } });
  }
  async function save(input: ScratchpadInput, item?: ScratchpadItem) {
    setError("");
    const problem = await ideas.save(input, item?.id);
    if (problem) return report(problem);
    void successHaptic();
    setSearch("");
    if (editing) {
      Keyboard.dismiss();
      close();
    } else {
      // The field stays open while it saves, so the next thought may already be in it.
      setThought((current) => (current.trim() === input.text ? "" : current));
    }
  }
  async function write(input: ScratchpadInput, item?: ScratchpadItem) {
    Keyboard.dismiss();
    setError("");
    report(
      await ideas.write(input, item, {
        onPost: (id) => {
          close();
          openPost(id);
        },
        onSaved: (saved) =>
          setEditing(
            (current) => current && { item: saved, input: scratchpadInput(workspaceId, saved) },
          ),
      }),
    );
  }
  async function remove(item: ScratchpadItem) {
    setError("");
    const problem = await ideas.remove(item);
    if (problem) return problem;
    close();
    setRemoved(ideaIsLinked(item, items) ? null : ideaCopy(scratchpadInput(workspaceId, item)));
    return "";
  }

  const open = useCallback(
    (item: ScratchpadItem) => {
      Keyboard.dismiss();
      setArriving(false);
      setError("");
      setEditing({ item, input: scratchpadInput(workspaceId, item) });
    },
    [workspaceId],
  );
  // A card has no room for what went wrong, so the idea opens with it.
  function openWithProblem(item: ScratchpadItem, problem: string) {
    if (!problem) return;
    open(item);
    report(problem);
  }
  function writeCard(item: ScratchpadItem) {
    if (item.publication_id) return openPost(item.publication_id);
    let kept = item;
    const input = scratchpadInput(workspaceId, item);
    void ideas
      .write(input, item, { onPost: openPost, onSaved: (saved) => (kept = saved) })
      .then((problem) => openWithProblem(kept, problem));
  }
  function removeIdea(item: ScratchpadItem) {
    if (ideaIsLinked(item, items)) setDeleting(item);
    else void remove(item).then((problem) => openWithProblem(item, problem));
  }
  const expireUndo = useCallback(() => setRemoved(null), []);

  const item = editing?.item;
  return (
    <>
      <Stack.Screen
        options={{
          title: editing ? "Idea" : "Ideas",
          headerRight: item
            ? () => (
                <IconButton
                  label="Delete idea"
                  role="delete"
                  disabled={busy}
                  onPress={() => (edited ? setDeleting(item) : removeIdea(item))}
                />
              )
            : undefined,
        }}
      />
      {editing ? (
        <IdeaEditor
          key={`${item?.id}:${item?.revision}`}
          busy={busy}
          changedElsewhere={edited && !busy ? outdated : undefined}
          dirty={edited}
          error={error}
          input={editing.input}
          item={item}
          onAI={() => {
            const scratchpad = sendScratchpadEntry(workspaceId, {
              idea: editing.input.text?.trim() ?? "",
            });
            router.push({ pathname: "/ideate", params: { scratchpad } });
          }}
          onChange={(patch) => {
            setError("");
            setEditing(
              (current) => current && { ...current, input: { ...current.input, ...patch } },
            );
          }}
          onKeepMine={() => {
            if (!outdated) return;
            setError("");
            setEditing({
              item: outdated,
              input: { ...editing.input, expected_revision: outdated.revision },
            });
          }}
          onOpenPost={openPost}
          onSave={() => void save(editing.input, item)}
          onUseTheirs={() => outdated && open(outdated)}
          onWrite={() => void write(editing.input, item)}
        />
      ) : (
        <FlatList
          data={shown}
          keyExtractor={ideaKey}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={process.env.EXPO_OS === "ios" ? "interactive" : "on-drag"}
          refreshControl={<RefreshControl {...pullRefresh} tintColor={colors.onSurfaceVariant} />}
          contentInsetAdjustmentBehavior="automatic"
          ItemSeparatorComponent={Gap}
          contentContainerStyle={{
            paddingBottom: spacing.extraLarge + insets.bottom,
            paddingHorizontal: spacing.large,
            paddingTop: spacing.small,
          }}
          ListHeaderComponent={
            <View style={{ gap: 10, paddingBottom: 10 }}>
              <IdeaCapture
                autoFocus={arriving}
                error={error}
                onChangeText={(text) => {
                  setThought(text);
                  setError("");
                }}
                onSave={() => void save({ ...scratchpadInput(workspaceId), text: thought.trim() })}
                saving={busy}
                text={thought}
              />
              {items.length > SEARCH_FROM || search ? (
                <TextField
                  accessibilityLabel="Search ideas"
                  autoCorrect={false}
                  clearButtonMode="while-editing"
                  onChangeText={setSearch}
                  placeholder="Search ideas"
                  returnKeyType="search"
                  value={search}
                />
              ) : null}
              {query.isError && query.data ? (
                <QueryNotice
                  message="Could not refresh your ideas."
                  retry={() => void query.refetch()}
                />
              ) : query.isError ? (
                <InitialQueryError
                  title="Could not load your ideas"
                  message="You can still write one down."
                  retry={() => void query.refetch()}
                />
              ) : query.data && query.fetchStatus === "paused" ? (
                <QueryNotice message="You are offline. Ideas may be out of date." offline />
              ) : null}
              <DelayedQueryPlaceholder
                pending={query.isPending}
                offline={query.fetchStatus === "paused"}
              />
            </View>
          }
          ListEmptyComponent={
            query.data && search ? (
              <EmptyState
                iconRole="search"
                title="No matches"
                action={{ label: "Clear search", onPress: () => setSearch("") }}
              />
            ) : null
          }
          renderItem={({ item: idea }) => (
            <SwipeAction enabled={!busy} label="Delete" onAction={() => removeIdea(idea)}>
              <IdeaCard disabled={busy} item={idea} onOpen={open} onWrite={writeCard} />
            </SwipeAction>
          )}
        />
      )}
      {removed && !editing ? (
        <View
          style={{
            bottom: insets.bottom + spacing.small,
            end: spacing.large,
            position: "absolute",
            start: spacing.large,
          }}
        >
          <UndoBar
            message="Idea deleted"
            disabled={busy}
            onExpire={expireUndo}
            onUndo={() =>
              void ideas.save(removed).then((problem) => {
                if (problem) report(problem);
                else setRemoved(null);
              })
            }
          />
        </View>
      ) : null}
      <ConfirmDrawer
        open={deleting !== null}
        title="Delete this idea?"
        body={
          deleting?.publication_id
            ? "Its post stays."
            : deleting && ideaIsLinked(deleting, items)
              ? "Another idea refers to it."
              : undefined
        }
        confirmLabel="Delete"
        errorMessage="Could not delete it. Try again."
        onConfirm={async () => {
          if (deleting && (await remove(deleting))) throw new Error("Could not delete it");
        }}
        onDismiss={() => setDeleting(null)}
      />
      <ConfirmDrawer
        open={discarding !== null}
        title="Discard unsaved changes?"
        cancelLabel="Keep writing"
        confirmLabel="Discard"
        onConfirm={() => discarding?.()}
        onDismiss={() => setDiscarding(null)}
      />
    </>
  );
}

function Gap() {
  return <View style={{ height: 10 }} />;
}
