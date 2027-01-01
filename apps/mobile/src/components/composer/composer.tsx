import { Stack } from "expo-router";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import { BackHandler, Linking, View } from "react-native";
import { KeyboardController, KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BottomDrawer } from "@/components/bottom-drawer";
import { CelebrationBurst } from "@/components/celebration-burst";
import { ComposerLinks } from "@/components/composer-links";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { DestinationChooser } from "@/components/destination-chooser";
import { FormScrollView } from "@/components/form-scroll-view";
import { NativeText } from "@/components/native-text";
import { blurPostEditor, type PostEditorHandle } from "@/components/post-editor";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { QueryNotice } from "@/components/query-state";
import { RoundButton } from "@/components/round-button";
import { BodyText, Button, Screen } from "@/components/ui";
import { openAccountSettings } from "@/lib/account-settings";
import {
  firstWrittenAccount,
  hasContent,
  primaryAction,
  saveState,
  tightestRooms,
} from "@/lib/composer/composer-state";
import { forgetKeptEdits, type KeptEdits, keptEditsScope } from "@/lib/composer/kept-edits";
import { keptEditsKey } from "@/lib/composer/new-post";
import { isPast } from "@/lib/composer/schedule-picker";
import type { SentPost } from "@/lib/composer/use-composer-delivery";
import { usePublicationComposer } from "@/lib/composer/use-publication-composer";
import { destinationNeedsAttention, destinationProblems } from "@/lib/destination-readiness";
import { dayTitle, formatTime, platformLabel } from "@/lib/format";
import { closeComposer } from "@/lib/open-composer";
import { attachmentRequirement } from "@/lib/publication-renditions";
import { useAccounts, useSocialSets } from "@/lib/queries";
import type { Publication } from "@/lib/query-cache";
import { useNativeTheme } from "@/theme";

import { AccountText } from "./account-text";
import { ComposerDock } from "./composer-dock";
import { GoingOutScreen } from "./going-out";
import { NetworkChips } from "./network-chips";
import { PostFit, type PostProblem } from "./post-fit";
import { PostMedia } from "./post-media";
import { PreviewSheet } from "./preview-sheet";
import { SharedText } from "./shared-text";
import { TimeSheet } from "./time-sheet";

type Sheet = "accounts" | "time" | "links" | "preview" | "more" | "close" | "delete";

function timeLabel(time: Date | null, now: boolean): string {
  if (now) return "Now";
  if (!time) return "No time";
  const title = dayTitle(time);
  const day = title.startsWith("To")
    ? title
    : time.toLocaleDateString("en", { day: "numeric", month: "short", weekday: "short" });
  return `${day} ${formatTime(time.toISOString())}`;
}

/** One screen for writing a post, new or saved, and for watching it go out. */
export function PostComposer(props: {
  autoFocus?: boolean;
  buildOnOpen?: boolean;
  celebrateOnOpen?: boolean;
  kept: KeptEdits | null;
  publication: Publication;
  /** What the last read of a saved post had to say. */
  refresh?: { failed: boolean; retry: () => void };
}) {
  const { kept, publication } = props;
  // Opened while it is on its way, there is nothing left to edit, unless words wait here.
  const [sent, setSent] = useState<SentPost | null>(() =>
    publication.status === "publishing" && !kept
      ? { action: "publish", id: publication.id, notices: [] }
      : null,
  );
  return (
    <>
      <Stack.Screen options={{ gestureEnabled: sent !== null, headerShown: false }} />
      {sent ? (
        <GoingOutScreen post={sent} onDone={closeComposer} />
      ) : (
        <Writing {...props} onSent={setSent} />
      )}
    </>
  );
}

function Writing({
  autoFocus = false,
  buildOnOpen = false,
  celebrateOnOpen = false,
  kept,
  onSent,
  publication,
  refresh,
}: React.ComponentProps<typeof PostComposer> & { onSent: (post: SentPost) => void }) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const insets = useSafeAreaInsets();
  const accounts = useAccounts();
  const socialSets = useSocialSets();
  // Edits made on an older version must not overwrite the newer one, so they are only shown.
  const [restored] = useState(() => (kept?.revision === publication.revision ? kept : null));
  const [outdated, setOutdated] = useState(() => (restored ? "" : (kept?.body ?? "")));
  const composer = usePublicationComposer({
    accounts,
    buildOnOpen,
    celebrateOnOpen,
    kept: restored,
    onSent,
    publication,
    socialSets,
  });
  const { actionError, delivery, destinations, draft, generation, keptEdits, media, online } =
    composer;
  const { readinessByAccount, readinessError, retryReadiness, selectedNotices } =
    composer.readiness;
  const { snapshot, scheduledAt } = draft;
  const { selectedIds } = destinations;

  const editor = useRef<PostEditorHandle>(null);
  const [dockHeight, setDockHeight] = useState(0);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [now, setNow] = useState(false);
  const [tab, setTab] = useState(() => firstWrittenAccount(publication));
  const [focus, setFocus] = useState(autoFocus);
  const openAccount = tab && selectedIds.includes(tab) ? tab : null;

  const accountOf = (id: string) => accounts.data?.find((account) => account.id === id);
  const platformOf = (id: string) =>
    accountOf(id)?.platform ??
    snapshot.renditions?.find((item) => item.social_account_id === id)?.platform ??
    "";

  const busy = delivery.pending !== null;
  const finished = snapshot.status === "published" || snapshot.status === "publishing";
  const locked = finished || (busy && delivery.pending !== "next-slot");
  const missingCatalogs = (draft.selectionTouched ? [accounts] : [accounts, socialSets]).filter(
    (query) => query.data === undefined,
  );
  const catalogOffline = missingCatalogs.some((query) => query.fetchStatus === "paused");
  const catalogFailed = catalogOffline || missingCatalogs.some((query) => query.isError);

  const sends = composer.readiness.computeReadinessInput(
    draft.attachments.flatMap((item) => (item.mediaId ? [item.mediaId] : [])),
  ).accountSegments;
  const rooms = tightestRooms(
    (openAccount ? [openAccount] : selectedIds).map((id) => ({
      id,
      platform: platformOf(id),
      texts: (sends?.[id] ?? []).map((part) => part.content),
      capability: readinessByAccount[id],
    })),
  );
  // Before the first word every network misses something, which helps nobody start.
  const started = Boolean(snapshot.id) || hasContent(draft);
  const problems: PostProblem[] = (started ? selectedIds : []).flatMap((id) => {
    const capability = readinessByAccount[id];
    const [first] = capability ? destinationProblems(capability) : [];
    if (!capability || !first) return [];
    const reconnect = [capability.immediate_readiness, capability.scheduled_readiness].some(
      (decision) => decision?.state === "reconnect_required",
    );
    return [{ accountId: id, platform: platformOf(id), reconnect, text: first }];
  });
  const shownProblem = openAccount
    ? problems.find((problem) => problem.accountId === openAccount)
    : problems[0];

  const primary = primaryAction({
    hasAccounts: selectedIds.length > 0 || !destinations.resolved,
    now,
    past: scheduledAt !== null && isPast(scheduledAt),
    status: snapshot.status,
    timed: scheduledAt !== null,
  });
  const delivers = primary?.action === "publish" || primary?.action === "schedule";

  /** Someone typing keeps the keyboard when they move to another account. */
  function openTab(next: string | null) {
    setFocus(KeyboardController.isVisible());
    setTab(next);
  }

  /** A sheet has the whole screen only once the keyboard is gone. */
  function openSheet(next: Sheet) {
    blurPostEditor();
    setSheet(next);
  }
  const closeSheet = () => setSheet(null);

  function setTime(time: Date | null) {
    draft.markEditorDirty();
    draft.setScheduledAt(time);
    setNow(false);
  }

  function act() {
    if (!primary) return;
    if (primary.action === "accounts" || primary.action === "time") openSheet(primary.action);
    else {
      blurPostEditor();
      delivery.run(primary.action);
    }
  }

  /** The words stay on this phone and are there when the post is opened again. */
  function leave() {
    keptEdits.keepNow();
    closeComposer();
  }

  function close() {
    const empty = !snapshot.id && !hasContent(draft);
    if (empty) keptEdits.forget();
    if (empty || !draft.unsaved) closeComposer();
    // The newer version is on the server, and these words are shown beside it next time.
    else if (delivery.failure === "changed") leave();
    else openSheet("close");
  }

  const closeFromSystem = useEffectEvent(close);
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      closeFromSystem();
      return true;
    });
    return () => subscription.remove();
  }, []);

  async function solve(problem: PostProblem) {
    if (!problem.reconnect) {
      // Already looking at the account, what is left is to change or drop it.
      if (openAccount === problem.accountId) openSheet("accounts");
      else openTab(problem.accountId);
      return;
    }
    await openAccountSettings(problem.accountId, snapshot.workspace_id);
    void accounts.refetch();
    retryReadiness();
  }

  // Two destinations on the same provider return the same declaration once.
  const notices = [
    ...new Map(selectedNotices("publish").map((notice) => [notice.text, notice])).values(),
  ];
  const canSave = online && delivery.failure !== "failed";
  const message = actionError
    ? { alert: true, text: actionError }
    : destinations.hasMessagingOnly && delivers
      ? { alert: false, text: "Remove messaging-only accounts before this can go out." }
      : undefined;

  return (
    <Screen>
      <View
        style={{
          alignItems: "center",
          flexDirection: "row",
          justifyContent: "space-between",
          paddingBottom: spacing.small,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
        }}
      >
        <RoundButton icon="close" label="Close" onPress={close} />
        <NativeText
          accessibilityLiveRegion="polite"
          maxFontSizeMultiplier={1.5}
          numberOfLines={1}
          style={[
            typography.bodyMedium,
            { color: colors.onSurfaceVariant, flex: 1, textAlign: "center" },
          ]}
        >
          {saveState({
            online,
            saving: delivery.saving,
            stored: Boolean(snapshot.id),
            unsaved: draft.unsaved,
          })}
        </NativeText>
        <RoundButton icon="views" label="Preview" onPress={() => openSheet("preview")} />
      </View>
      <NetworkChips
        chips={selectedIds.map((id) => ({
          account: accountOf(id),
          id,
          needsWork: Boolean(
            started && readinessByAccount[id] && destinationNeedsAttention(readinessByAccount[id]),
          ),
          platform: platformOf(id),
        }))}
        onAdd={() => openSheet("accounts")}
        onSelect={openTab}
        selected={openAccount}
      />
      <FormScrollView
        bottomOffset={dockHeight + spacing.large}
        contentContainerStyle={{
          gap: spacing.medium,
          padding: spacing.large,
          paddingTop: spacing.medium,
        }}
        style={{ flex: 1 }}
      >
        {outdated ? (
          <View style={{ gap: spacing.extraSmall }}>
            <BodyText>This post changed elsewhere. You had also written:</BodyText>
            <NativeText
              selectable
              style={[
                typography.bodyLarge,
                { color: colors.onSurface, paddingStart: spacing.medium },
              ]}
            >
              {outdated}
            </NativeText>
            <Button
              title="Remove"
              intent="quiet"
              style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
              onPress={() => {
                setOutdated("");
                if (!draft.unsaved) void forgetKeptEdits(keptEditsScope(keptEditsKey(snapshot)));
              }}
            />
          </View>
        ) : restored && !openAccount ? (
          <BodyText accessibilityLiveRegion="polite">Your unsaved words are back.</BodyText>
        ) : null}
        {openAccount ? (
          <AccountText
            key={openAccount}
            autoFocus={focus}
            account={accountOf(openAccount)}
            accountId={openAccount}
            capability={readinessByAccount[openAccount]}
            disabled={locked}
            draft={draft}
            editor={editor}
            platform={platformOf(openAccount)}
          />
        ) : (
          <SharedText
            autoFocus={focus}
            disabled={locked}
            draft={draft}
            editor={editor}
            media={media}
          />
        )}
        {openAccount ? null : <PostMedia attachments={draft.attachments} media={media} />}
        <PostFit
          rooms={rooms}
          problem={shownProblem}
          more={openAccount ? 0 : problems.length - 1}
          onProblem={(problem) => void solve(problem).catch(() => undefined)}
        />
        {(snapshot.renditions ?? []).flatMap((rendition) =>
          (rendition.segments ?? []).flatMap((segment) => {
            const requirement = attachmentRequirement(segment.settings);
            const met = (segment.media ?? []).some((item) =>
              item.mime_type.startsWith(`${requirement?.kind}/`),
            );
            return requirement && !met
              ? [
                  <View key={segment.id} style={{ gap: spacing.extraSmall }}>
                    <BodyText style={{ color: colors.onSurface }}>
                      {`${platformLabel(rendition.platform)} needs ${requirement.kind === "video" ? "a demo video" : "an image"}`}
                    </BodyText>
                    <BodyText>{requirement.brief}</BodyText>
                  </View>,
                ]
              : [];
          }),
        )}
        {generation.statusMessage ? (
          <BodyText accessibilityLiveRegion="polite">{generation.statusMessage}</BodyText>
        ) : null}
        {refresh?.failed ? (
          <QueryNotice
            message="Could not refresh this post. You can keep editing this copy."
            retry={refresh.retry}
          />
        ) : null}
        {!destinations.resolved && catalogFailed ? (
          <QueryNotice
            message="Could not load your accounts. You can keep writing."
            offline={catalogOffline}
            retry={() => missingCatalogs.forEach((query) => void query.refetch())}
          />
        ) : null}
        {notices.map((notice) => (
          <BodyText key={notice.text}>{withLinks(notice, colors.primary)}</BodyText>
        ))}
      </FormScrollView>
      <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
        <ComposerDock
          bottomInset={insets.bottom}
          message={message}
          onHeight={setDockHeight}
          time={timeLabel(scheduledAt, now)}
          onTime={() => openSheet("time")}
          tools={[
            {
              icon: "image",
              label: "Add photos or video",
              disabled: locked,
              onPress: () => void media.pickFromLibrary(),
            },
            {
              icon: "camera",
              label: "Take a photo",
              disabled: locked,
              onPress: () => void media.takePhoto(),
            },
            {
              icon: "mention",
              label: "Mention",
              disabled: locked,
              onPress: () => editor.current?.mention(),
            },
            { icon: "link", label: "Link clicks", onPress: () => openSheet("links") },
            { icon: "more", label: "More", onPress: () => openSheet("more") },
          ]}
          assist={{
            disabled: locked || !destinations.hasDestinations || !draft.body.trim(),
            loading: generation.generatePost.pending,
            onPress: generation.generatePost.run,
          }}
          primary={
            primary
              ? {
                  disabled:
                    busy ||
                    (delivers &&
                      (!hasContent(draft) ||
                        !destinations.hasDestinations ||
                        destinations.hasMessagingOnly)) ||
                    (primary.action === "save" &&
                      (!destinations.resolved || (!snapshot.id && !hasContent(draft)))),
                  label: primary.label,
                  loading: busy && delivery.pending === primary.action,
                  onPress: act,
                }
              : undefined
          }
        />
      </KeyboardStickyView>

      {sheet === "accounts" ? (
        <BottomDrawer open title="Post to" onDismiss={closeSheet}>
          <DestinationChooser
            allowEmpty
            accounts={accounts}
            socialSets={socialSets}
            selectedIds={selectedIds}
            activeSetId={destinations.activeSocialSetId}
            renditions={snapshot.renditions}
            notice={
              readinessError ? (
                <QueryNotice
                  message="Could not check if these accounts are ready."
                  retry={retryReadiness}
                  offline={!online}
                />
              ) : null
            }
            onApplySet={destinations.applySocialSet}
            onToggle={destinations.toggleAccount}
            onConfirm={closeSheet}
            rowNote={(id) =>
              problems
                .filter((problem) => problem.accountId === id)
                .map((problem) => (
                  <BodyText key={id} accessibilityRole="alert" style={{ color: colors.error }}>
                    {problem.text}
                  </BodyText>
                ))
            }
          />
        </BottomDrawer>
      ) : null}
      {sheet === "time" ? (
        <TimeSheet
          error={actionError}
          loadingSlot={delivery.pending === "next-slot"}
          now={now}
          onDismiss={closeSheet}
          onNextSlot={() => delivery.run("next-slot", { onSlot: setTime })}
          onNow={() => setNow(true)}
          onTime={setTime}
          scheduledAt={scheduledAt}
          timeRequired={snapshot.status === "scheduled"}
        />
      ) : null}
      {sheet === "links" ? (
        <ComposerLinks
          draft={draft}
          accounts={accounts.data ?? []}
          accountIds={selectedIds}
          disabled={locked}
          onDismiss={closeSheet}
        />
      ) : null}
      {sheet === "preview" ? (
        <PreviewSheet
          attachments={draft.attachments}
          onDismiss={closeSheet}
          posts={(openAccount ? [openAccount] : selectedIds).map((id) => ({
            account: accountOf(id),
            accountId: id,
            parts: (sends?.[id] ?? []).map((part) => part.content),
            platform: platformOf(id),
          }))}
        />
      ) : null}
      <BottomDrawer compact open={sheet === "more"} title="Post" onDismiss={closeSheet}>
        <RowGroup>
          <PressableRow
            chevron
            icon="account"
            title="Post to"
            detail={
              selectedIds.length === 1 ? "1 account" : `${selectedIds.length || "No"} accounts`
            }
            onPress={() => setSheet("accounts")}
          />
          <PressableRow
            icon="delete"
            tone="destructive"
            title={snapshot.status === "draft" ? "Delete draft" : "Delete post"}
            disabled={busy || delivery.saving}
            onPress={() => setSheet("delete")}
          />
        </RowGroup>
      </BottomDrawer>
      <ConfirmDrawer
        open={sheet === "close"}
        title={canSave ? "Save your changes?" : online ? "Not saved yet" : "You are offline"}
        body={canSave ? undefined : "Your words can wait on this phone until you open this again."}
        alternative={
          canSave
            ? {
                label: "Save",
                disabled: !destinations.resolved || busy,
                onPress: () => delivery.run("save"),
              }
            : { label: "Keep on this phone", onPress: leave }
        }
        cancelLabel="Keep editing"
        confirmLabel="Discard"
        onConfirm={() => {
          keptEdits.forget();
          closeComposer();
        }}
        onDismiss={closeSheet}
      />
      <ConfirmDrawer
        open={sheet === "delete"}
        title={snapshot.status === "draft" ? "Delete draft?" : "Delete post?"}
        body="This cannot be undone."
        confirmLabel="Delete"
        errorMessage={actionError ?? "Could not delete it. Try again."}
        onConfirm={delivery.deleteDraft}
        onDismiss={closeSheet}
      />
      <CelebrationBurst trigger={generation.celebrationTrigger} />
    </Screen>
  );
}

function withLinks(
  notice: { text: string; links?: { label: string; url: string }[] | null },
  color: string,
): ReactNode[] {
  const parts: ReactNode[] = [];
  let rest = notice.text;
  for (const link of notice.links ?? []) {
    const index = rest.indexOf(link.label);
    if (index < 0) continue;
    parts.push(
      rest.slice(0, index),
      <NativeText
        key={link.url}
        accessibilityRole="link"
        style={{ color, textDecorationLine: "underline" }}
        onPress={() => void Linking.openURL(link.url)}
      >
        {link.label}
      </NativeText>,
    );
    rest = rest.slice(index + link.label.length);
  }
  parts.push(rest);
  return parts;
}
