import { FormScrollView } from "@/components/form-scroll-view";
import { ConfirmDrawer } from "@/components/confirm-drawer";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import {
  forgetKeptEdits,
  type KeptEdits,
  keptEditsScope,
  readKeptEdits,
} from "@/lib/composer/kept-edits";
import { usePublicationComposer } from "@/lib/composer/use-publication-composer";
import { AccountImageFit } from "@/components/account-image-fit";
import { PostEditor } from "@/components/post-editor";
import { readMentionMetadata } from "@openpost/platform-text/mentions";
import { NativeText as Text } from "@/components/native-text";
import { recordNativeFirstComposition } from "@/lib/telemetry/composition";
import { MediaImage } from "@/components/media-image";
import { ComposerLinks } from "@/components/composer-links";
import { DestinationChooser } from "@/components/destination-chooser";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Keyboard, Linking, StyleSheet, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BodyText, Button, IconButton, Screen, StatusBadge, TextField } from "@/components/ui";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { CelebrationBurst } from "@/components/celebration-burst";
import { BottomDrawer } from "@/components/bottom-drawer";
import { ProtectedIcon } from "@/components/protected-icon";
import { isPast, nextHour, SchedulePicker } from "@/lib/composer/schedule-picker";
import { destinationSummaryLabel } from "@/lib/destination-selection";
import {
  destinationProblems,
  type ResolvedDestinationCapability,
} from "@/lib/destination-readiness";
import { formatDateTime, platformLabel } from "@/lib/format";
import {
  accountHasOwnText,
  attachmentRequirement,
  mobileRenditionTextFields,
  mobileRenditionTextValue,
  renditionImages,
} from "@/lib/publication-renditions";
import { type Publication } from "@/lib/query-cache";
import {
  useAccounts,
  usePublication,
  useSocialSets,
  useWorkspaceCapabilities,
} from "@/lib/queries";
import { useNativeTheme } from "@/theme";

/** More than this pushes the writing off a phone screen. */
const SHOWN_PROBLEMS = 3;

type PublicationDetail = Publication;
type AccountsQuery = ReturnType<typeof useAccounts>;
type SocialSetsQuery = ReturnType<typeof useSocialSets>;

export default function ComposeScreen() {
  const { id, build, celebrate } = useLocalSearchParams<{
    id: string;
    build?: string;
    celebrate?: string;
  }>();

  const publication = usePublication(id);
  const accounts = useAccounts();
  const socialSets = useSocialSets();
  const workspace = useWorkspaceCapabilities();
  const [kept, setKept] = useState<KeptEdits | null>();
  useEffect(() => {
    let open = true;
    void readKeptEdits(keptEditsScope(id))
      .catch(() => null)
      .then((edits) => open && setKept(edits));
    return () => {
      open = false;
    };
  }, [id]);
  if (!workspace?.can_edit)
    return (
      <Screen>
        <BodyText>This Workspace is read-only for your role.</BodyText>
        <Button
          title="View post"
          onPress={() => router.replace({ pathname: "/publications/[id]", params: { id } })}
        />
      </Screen>
    );

  if (kept === undefined || (publication.isPending && !publication.data)) {
    return (
      <Screen style={styles.coldState}>
        <Stack.Screen options={{ headerShown: false }} />
        <DelayedQueryPlaceholder
          pending
          shape="editor"
          offline={publication.fetchStatus === "paused"}
        />
      </Screen>
    );
  }

  if (!publication.data) {
    return (
      <Screen style={styles.coldState}>
        <Stack.Screen options={{ headerShown: false }} />
        <InitialQueryError
          title="Could not open this draft"
          message={
            publication.error instanceof Error ? publication.error.message : "Failed to load"
          }
          retry={() => void publication.refetch()}
          secondaryAction={{ label: "Close", onPress: () => router.back() }}
        />
      </Screen>
    );
  }

  return (
    <Composer
      key={String(id)}
      kept={kept}
      buildOnOpen={build === "1"}
      celebrateOnOpen={celebrate === "1"}
      id={id}
      pub={publication.data}
      accounts={accounts}
      socialSets={socialSets}
      refreshError={publication.isError}
      refreshPaused={publication.fetchStatus === "paused"}
      onRefreshPublication={() => void publication.refetch()}
    />
  );
}

function Composer({
  id,
  kept,
  pub,
  accounts,
  socialSets,
  refreshError,
  refreshPaused,
  onRefreshPublication,
  buildOnOpen,
  celebrateOnOpen,
}: {
  id: string;
  kept: KeptEdits | null;
  pub: PublicationDetail;
  accounts: AccountsQuery;
  socialSets: SocialSetsQuery;
  refreshError: boolean;
  refreshPaused: boolean;
  onRefreshPublication: () => void;
  buildOnOpen: boolean;
  celebrateOnOpen: boolean;
}) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  // Edits made on an older version must not overwrite the newer one, so they are only shown.
  const [restored] = useState(() => (kept?.revision === pub.revision ? kept : null));
  const [outdated, setOutdated] = useState(() => (restored ? "" : (kept?.body ?? "")));
  const { draft, forgetEdits, media, readiness, delivery, generation, destinations, actionError } =
    usePublicationComposer({
      publication: pub,
      kept: restored,
      accounts,
      socialSets,
      id,
      buildOnOpen,
      celebrateOnOpen,
    });
  const { snapshot, body, scheduledAt } = draft;
  const { selectedIds, hasDestinations, activeSocialSetId, toggleAccount, applySocialSet } =
    destinations;
  const canDeliver = hasDestinations && !destinations.hasMessagingOnly;
  const missingCatalogs = (draft.selectionTouched ? [accounts] : [accounts, socialSets]).filter(
    (query) => query.data === undefined,
  );
  const destinationsOffline = missingCatalogs.some((query) => query.fetchStatus === "paused");
  const { statusMessage, celebrationTrigger } = generation;
  const { selectedNotices, readinessByAccount, readinessError, retryReadiness, attentionCount } =
    readiness;
  const insets = useSafeAreaInsets();
  const [footerHeight, setFooterHeight] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [destinationDrawerOpen, setDestinationDrawerOpen] = useState(false);
  const [scheduleDrawerOpen, setScheduleDrawerOpen] = useState(false);
  const [expandedAccount, setExpandedAccount] = useState<string | null>(null);
  const isScheduled = snapshot.status === "scheduled" || snapshot.status === "publishing";
  const canPublish = snapshot.status !== "published" && snapshot.status !== "publishing";
  const busy = delivery.pending !== null;
  const catalogFailed = destinationsOffline || missingCatalogs.some((query) => query.isError);

  /** A sheet has the whole screen only once the keyboard is gone. */
  function openSheet(open: (value: boolean) => void) {
    Keyboard.dismiss();
    open(true);
  }

  function close() {
    if (draft.hasUnsavedChanges()) openSheet(setDiscardOpen);
    else router.back();
  }

  function renderPublishNotices() {
    // Two destinations on the same provider return the same declaration once.
    const notices = [
      ...new Map(selectedNotices("publish").map((notice) => [notice.text, notice])).values(),
    ];
    if (notices.length === 0) return null;
    return (
      <View style={{ gap: spacing.extraSmall }}>
        {notices.map((notice) => (
          <BodyText key={notice.text}>{noticeParts(notice)}</BodyText>
        ))}
      </View>
    );
  }

  function noticeParts(notice: { text: string; links?: { label: string; url: string }[] | null }) {
    const parts: ReactNode[] = [];
    let rest = notice.text;
    for (const link of notice.links ?? []) {
      const index = rest.indexOf(link.label);
      if (index < 0) continue;
      parts.push(rest.slice(0, index));
      parts.push(
        <Text
          key={link.url}
          accessibilityRole="link"
          style={{ color: colors.primary, textDecorationLine: "underline" }}
          onPress={() => void Linking.openURL(link.url)}
        >
          {link.label}
        </Text>,
      );
      rest = rest.slice(index + link.label.length);
    }
    parts.push(rest);
    return parts;
  }

  function renderAccountAction(accountId: string, selected: boolean) {
    if (!selected) return null;
    return (
      <Button
        title={expandedAccount === accountId ? "Hide" : "Edit"}
        intent="quiet"
        onPress={() => setExpandedAccount(expandedAccount === accountId ? null : accountId)}
        style={styles.customizeButton}
      />
    );
  }

  function renderAccountNote(accountId: string) {
    const capability = readinessByAccount[accountId];
    const postingAs = capability?.posting_as?.trim();
    const problems = capability ? destinationProblems(capability) : [];
    const ownText = accountHasOwnText(snapshot, accountId, draft.renditionTextEdits[accountId]);
    if (!postingAs && !problems.length && !ownText) return null;
    return (
      <>
        {postingAs ? <BodyText numberOfLines={1}>{`Posting to ${postingAs}`}</BodyText> : null}
        {ownText ? <BodyText>Own text</BodyText> : null}
        {problems.map((problem) => (
          <BodyText key={problem} accessibilityRole="alert" style={{ color: colors.error }}>
            {problem}
          </BodyText>
        ))}
      </>
    );
  }
  function renderAccountOverrides(accountId: string) {
    return expandedAccount === accountId ? (
      <AccountOverrides
        accountId={accountId}
        account={accounts.data?.find((account) => account.id === accountId)}
        draft={draft}
        capability={readinessByAccount[accountId]}
      />
    ) : null;
  }

  return (
    <Screen>
      <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
      <View style={styles.modalHeader}>
        <View style={styles.headerSide}>
          <Button title="Cancel" intent="quiet" onPress={close} style={styles.headerCancel} />
        </View>
        <View>
          <StatusBadge status={snapshot.status} />
        </View>
        <View style={[styles.headerSide, styles.headerEnd]}>
          <IconButton label="More actions" role="more" onPress={() => openSheet(setMenuOpen)} />
          <Button
            title="Done"
            intent="quiet"
            loading={delivery.pending === "save"}
            disabled={!destinations.resolved}
            accessibilityHint="Save draft and close the editor"
            onPress={() => delivery.run("save")}
            style={styles.headerDone}
          />
        </View>
      </View>

      <FormScrollView
        bottomOffset={footerHeight + spacing.large}
        contentContainerStyle={[
          styles.content,
          { gap: spacing.large, paddingHorizontal: spacing.large },
        ]}
        style={{ flex: 1 }}
      >
        {outdated ? (
          <View style={{ gap: spacing.extraSmall }}>
            <BodyText>This post changed elsewhere. You had also written:</BodyText>
            <Text
              selectable
              style={[
                typography.bodyLarge,
                { color: colors.onSurface, paddingStart: spacing.medium },
              ]}
            >
              {outdated}
            </Text>
            <Button
              title="Remove"
              intent="quiet"
              style={{ alignSelf: "flex-start", paddingHorizontal: 0 }}
              onPress={() => {
                setOutdated("");
                if (!draft.hasUnsavedChanges()) void forgetKeptEdits(keptEditsScope(id));
              }}
            />
          </View>
        ) : restored ? (
          <BodyText accessibilityLiveRegion="polite">Your unsaved changes are back.</BodyText>
        ) : null}
        <ComposerText
          draft={draft}
          media={media}
          generation={generation}
          hasDestinations={hasDestinations}
        />
        <ComposerAttachmentList attachments={draft.attachments} media={media} />
        {(snapshot.renditions ?? []).flatMap((rendition) =>
          (rendition.segments ?? []).flatMap((segment) => {
            const requirement = attachmentRequirement(segment.settings);
            return requirement &&
              !(segment.media ?? []).some((media) =>
                media.mime_type.startsWith(`${requirement.kind}/`),
              )
              ? [
                  <View key={segment.id} style={{ gap: spacing.extraSmall }}>
                    <BodyText style={{ color: colors.onSurface }}>
                      {requirement.kind === "video" ? "Demo video needed" : "Image needed"}
                    </BodyText>
                    <BodyText>{requirement.brief}</BodyText>
                    <BodyText>Add it using Photos before publishing.</BodyText>
                  </View>,
                ]
              : [];
          }),
        )}
        {statusMessage ? (
          <BodyText accessibilityLiveRegion="polite">{statusMessage}</BodyText>
        ) : null}
        {refreshError ? (
          <QueryNotice
            message="Could not refresh this draft. You can keep editing this copy."
            retry={onRefreshPublication}
          />
        ) : null}
        {refreshPaused ? (
          <QueryNotice message="You are offline. You can keep editing the current draft." offline />
        ) : null}
        {!destinations.resolved && catalogFailed ? (
          <QueryNotice
            message="Could not load destinations. You can keep editing while you retry."
            offline={destinationsOffline}
            retry={() => missingCatalogs.forEach((query) => void query.refetch())}
          />
        ) : null}
        <View>
          <RowGroup>
            <PressableRow
              chevron
              icon="account"
              title="Post to"
              detail={
                destinations.resolved || catalogFailed
                  ? selectedIds.length
                    ? selectedSetLabel(
                        socialSets.data ?? [],
                        activeSocialSetId,
                        selectedIds.length,
                        attentionCount,
                      )
                    : "No accounts chosen"
                  : "Loading destinations…"
              }
              accessibilityLabel="Choose Social Set and destinations"
              onPress={() => openSheet(setDestinationDrawerOpen)}
            />
            <PressableRow
              chevron
              icon="calendar"
              title="Publish time"
              detail={scheduledAt ? formatDateTime(scheduledAt.toISOString()) : "Next open slot"}
              onPress={() => openSheet(setScheduleDrawerOpen)}
            />
          </RowGroup>
          <PostProblems
            accountIds={selectedIds}
            accounts={accounts.data}
            readiness={readinessByAccount}
          />
          <ComposerLinks
            draft={draft}
            accounts={accounts.data ?? []}
            accountIds={selectedIds}
            disabled={busy}
            onChooseAccounts={() => openSheet(setDestinationDrawerOpen)}
          />
        </View>

        {renderPublishNotices()}
      </FormScrollView>
      <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
        <View
          onLayout={(event) => setFooterHeight(event.nativeEvent.layout.height)}
          style={{
            backgroundColor: colors.background,
            borderTopColor: colors.outlineVariant,
            borderTopWidth: StyleSheet.hairlineWidth,
            gap: spacing.small,
            paddingHorizontal: spacing.large,
            paddingTop: spacing.small,
            paddingBottom: insets.bottom + spacing.small,
          }}
        >
          {actionError ? (
            <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
              {actionError}
            </BodyText>
          ) : destinations.hasMessagingOnly ? (
            <BodyText>Remove messaging-only accounts before publishing or scheduling.</BodyText>
          ) : null}
          {canPublish ? (
            <View style={styles.footerActions}>
              <Button
                title="Publish now"
                intent="quiet"
                onPress={() => delivery.run("publish")}
                disabled={busy || !canDeliver}
                loading={delivery.pending === "publish"}
                style={styles.footerAction}
              />
              {isScheduled ? null : destinations.resolved && !selectedIds.length ? (
                <Button
                  title="Choose accounts"
                  intent="focal"
                  onPress={() => openSheet(setDestinationDrawerOpen)}
                  style={styles.footerAction}
                />
              ) : (
                <Button
                  title={scheduledAt ? "Schedule" : "Queue next slot"}
                  intent="focal"
                  onPress={() => delivery.run(scheduledAt ? "schedule" : "queue")}
                  disabled={busy || !canDeliver || !(body.trim() || draft.attachments.length)}
                  loading={delivery.pending === "queue" || delivery.pending === "schedule"}
                  style={styles.footerAction}
                />
              )}
            </View>
          ) : null}
        </View>
      </KeyboardStickyView>

      {destinationDrawerOpen ? (
        <BottomDrawer open title="Post to" onDismiss={() => setDestinationDrawerOpen(false)}>
          <DestinationChooser
            allowEmpty
            accounts={accounts}
            socialSets={socialSets}
            selectedIds={selectedIds}
            activeSetId={activeSocialSetId}
            renditions={snapshot.renditions}
            notice={
              readinessError ? (
                <QueryNotice
                  message="Could not check destination readiness. You can keep editing."
                  retry={retryReadiness}
                  offline={accounts.fetchStatus === "paused" || socialSets.fetchStatus === "paused"}
                />
              ) : null
            }
            onApplySet={applySocialSet}
            onToggle={toggleAccount}
            onConfirm={() => setDestinationDrawerOpen(false)}
            rowAction={renderAccountAction}
            rowNote={renderAccountNote}
            expandedContent={renderAccountOverrides}
          />
        </BottomDrawer>
      ) : null}

      <BottomDrawer
        compact
        open={menuOpen}
        title="Post actions"
        onDismiss={() => setMenuOpen(false)}
      >
        <RowGroup>
          <PressableRow
            icon="delete"
            tone="destructive"
            title="Delete draft"
            disabled={busy}
            onPress={() => {
              setMenuOpen(false);
              setDeleteOpen(true);
            }}
          />
        </RowGroup>
      </BottomDrawer>
      <ConfirmDrawer
        open={discardOpen}
        title="Save your changes?"
        alternative={{
          label: "Save",
          disabled: !destinations.resolved || busy,
          onPress: () => delivery.run("save"),
        }}
        cancelLabel="Keep editing"
        confirmLabel="Discard"
        onConfirm={() => {
          forgetEdits();
          router.back();
        }}
        onDismiss={() => setDiscardOpen(false)}
      />
      <ConfirmDrawer
        open={deleteOpen}
        title="Delete draft?"
        body="This cannot be undone."
        confirmLabel="Delete"
        errorMessage={actionError ?? "Could not delete the draft. Try again."}
        onConfirm={delivery.deleteDraft}
        onDismiss={() => setDeleteOpen(false)}
      />
      <ComposerScheduleDrawer
        open={scheduleDrawerOpen}
        onDismiss={() => setScheduleDrawerOpen(false)}
        draft={draft}
        delivery={delivery}
        hasDestinations={canDeliver}
        actionError={actionError}
      />
      <CelebrationBurst trigger={celebrationTrigger} />
    </Screen>
  );
}

type ComposerState = ReturnType<typeof usePublicationComposer>;

function AccountOverrides({
  accountId,
  account,
  draft,
  capability,
}: {
  accountId: string;
  account: NonNullable<AccountsQuery["data"]>[number] | undefined;
  draft: ComposerState["draft"];
  capability?: ResolvedDestinationCapability;
}) {
  const { colors, shape, spacing } = useNativeTheme().manifest;
  const {
    snapshot,
    imageChoices,
    setImageChoices,
    markEditorDirty,
    renditionTextEdits,
    annotatedRenditionEdits,
    setRenditionTextEdits,
    setAnnotatedRenditionEdits,
  } = draft;
  const platform = account?.platform ?? "";
  const accountKind = account?.account_kind;
  return (
    <View style={{ gap: spacing.medium, paddingVertical: spacing.medium }}>
      {mobileRenditionTextFields(snapshot, accountId).map((field, index, fields) => (
        <View
          key={field.key}
          style={{
            backgroundColor: colors.background,
            borderColor: colors.outlineVariant,
            borderRadius: shape.medium,
            borderWidth: StyleSheet.hairlineWidth,
            paddingHorizontal: spacing.medium,
            paddingVertical: spacing.extraSmall,
          }}
        >
          {fields.length > 1 ? <BodyText>Text {index + 1}</BodyText> : null}
          <PostEditor
            value={
              annotatedRenditionEdits[accountId]?.[field.key] ??
              mobileRenditionTextValue(
                snapshot,
                accountId,
                field.key,
                renditionTextEdits[accountId]?.[field.key] ?? field.value,
              )
            }
            accountId={accountId}
            platform={platform}
            accountKind={accountKind}
            instanceURL={account?.instance_url}
            workspaceId={snapshot.workspace_id}
            label={`Custom text ${index + 1} for ${platformLabel(platform)}`}
            placeholder="Account version"
            onChange={(value) => {
              markEditorDirty();
              setAnnotatedRenditionEdits((current) => ({
                ...current,
                [accountId]: { ...current[accountId], [field.key]: value },
              }));
              setRenditionTextEdits((current) => ({
                ...current,
                [accountId]: {
                  ...current[accountId],
                  [field.key]: value.body,
                },
              }));
            }}
          />
        </View>
      ))}
      {(() => {
        const rendition = snapshot.renditions?.find((item) => item.social_account_id === accountId);
        const profile = rendition?.output_profile || capability?.output_profile || "";
        const images = rendition
          ? renditionImages(rendition)
          : [
              ...new Map(
                (snapshot.segments ?? [])
                  .flatMap((source) => source.media ?? [])
                  .filter((media) => media.mime_type?.startsWith("image/"))
                  .map((media) => [media.id, media]),
              ).values(),
            ];
        return images.map((media) => (
          <AccountImageFit
            key={`${accountId}:${profile}:${media.id}`}
            accountId={accountId}
            media={media}
            profile={profile}
            settings={rendition?.settings ?? {}}
            choice={imageChoices[`${accountId}:${media.id}`]}
            onChange={(choice) => {
              if (choice.selected || imageChoices[`${accountId}:${media.id}`]?.selected)
                markEditorDirty();
              setImageChoices((current) => ({
                ...current,
                [`${accountId}:${media.id}`]: choice,
              }));
            }}
          />
        ));
      })()}
    </View>
  );
}

function ComposerText({
  draft,
  media,
  generation,
  hasDestinations,
}: {
  draft: ComposerState["draft"];
  media: ComposerState["media"];
  generation: ComposerState["generation"];
  hasDestinations: boolean;
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const { snapshot, body, setBody, canonicalTextEdits, setCanonicalTextEdits, markEditorDirty } =
    draft;
  const { appendAttachments, pickFromLibrary, takePhoto } = media;
  const { generatePost } = generation;
  const firstKey = snapshot.segments?.[0]?.id ?? "first";
  return (
    <View style={{ gap: spacing.medium }}>
      <PostEditor
        workspaceId={snapshot.workspace_id}
        value={
          canonicalTextEdits[firstKey] ?? {
            body,
            mentions: readMentionMetadata(body, snapshot.segments?.[0]?.settings?.mentions)?.spans,
          }
        }
        onChange={(value) => {
          markEditorDirty();
          setBody(value.body);
          setCanonicalTextEdits((current) => ({
            ...current,
            [firstKey]: value,
          }));
          if (value.body.trim()) void recordNativeFirstComposition("text");
        }}
        label="Post text"
        minHeight={(snapshot.segments?.length ?? 0) > 1 ? 88 : 144}
        placeholder="What do you want to say?"
        onImages={(images, focus) => appendAttachments(images, focus)}
      />
      {(snapshot.segments ?? []).slice(1).map((segment, index) => (
        <View
          key={segment.id}
          style={{
            borderTopColor: colors.outlineVariant,
            borderTopWidth: StyleSheet.hairlineWidth,
            paddingTop: spacing.medium,
          }}
        >
          <BodyText>Text {index + 2}</BodyText>
          <PostEditor
            workspaceId={snapshot.workspace_id}
            label={`Post text ${index + 2}`}
            placeholder="Add to the thread"
            value={
              canonicalTextEdits[segment.id] ?? {
                body: segment.body,
                mentions: readMentionMetadata(segment.body, segment.settings?.mentions)?.spans,
              }
            }
            onChange={(value) => {
              markEditorDirty();
              setCanonicalTextEdits((current) => ({
                ...current,
                [segment.id]: value,
              }));
            }}
          />
        </View>
      ))}

      <View style={styles.attachRow}>
        <Button
          title="Photos"
          icon="gallery"
          display="icon"
          intent="ordinary"
          onPress={() => void pickFromLibrary()}
        />
        <Button
          title="Camera"
          icon="camera"
          display="icon"
          intent="ordinary"
          onPress={() => void takePhoto()}
        />
        <Button
          title="AI assist"
          icon="sparkles"
          intent="ordinary"
          onPress={() => generatePost.run()}
          disabled={generatePost.pending || !hasDestinations || !body.trim()}
          loading={generatePost.pending}
        />
      </View>
    </View>
  );
}

function ComposerAttachmentList({
  attachments,
  media,
}: {
  attachments: ComposerState["draft"]["attachments"];
  media: ComposerState["media"];
}) {
  const { colors, editor, shape, spacing } = useNativeTheme().manifest;
  const { setAttachmentAlt, moveAttachment, removeAttachment } = media;
  if (!attachments.length) return null;
  return (
    <View style={{ gap: spacing.large }}>
      {attachments.map((attachment, index) => (
        <View key={attachment.localId} style={{ flexDirection: "row", gap: spacing.medium }}>
          <View style={styles.thumbWrap}>
            {attachment.uri && attachment.mimeType.startsWith("image/") ? (
              <MediaImage
                uri={attachment.uri}
                size="md"
                style={[styles.thumb, { borderRadius: shape.medium }]}
                contentFit="cover"
              />
            ) : (
              <View
                style={[
                  styles.thumb,
                  styles.thumbPlaceholder,
                  { backgroundColor: colors.surfaceContainerHigh },
                ]}
              >
                <ProtectedIcon
                  role={attachment.mimeType.startsWith("video/") ? "video" : "image"}
                  size={24}
                  tintColor={colors.onSurfaceVariant}
                />
              </View>
            )}
            {attachment.status === "uploading" ? (
              <View
                accessible
                accessibilityLabel={`Uploading ${attachment.filename}`}
                accessibilityRole="progressbar"
                style={[styles.thumbOverlay, { backgroundColor: editor.mediaScrim }]}
              >
                <ActivityIndicator size="small" color={editor.canvasSelectionText} />
              </View>
            ) : attachment.status === "error" ? (
              <View
                accessible
                accessibilityLabel={`Upload failed for ${attachment.filename}`}
                accessibilityRole="alert"
                style={[styles.thumbOverlay, { backgroundColor: editor.mediaScrim }]}
              >
                <ProtectedIcon role="warning" size={18} tintColor={editor.canvasSelectionText} />
              </View>
            ) : null}
          </View>
          <View style={styles.attachmentDetails}>
            <View style={styles.attachmentActions}>
              <BodyText numberOfLines={1} ellipsizeMode="middle" style={{ flex: 1 }}>
                {attachment.filename}
              </BodyText>
              {index > 0 ? (
                <IconButton
                  label="Move attachment earlier"
                  role="back"
                  onPress={() => moveAttachment(index, -1)}
                />
              ) : null}
              {index < attachments.length - 1 ? (
                <IconButton
                  label="Move attachment later"
                  role="next"
                  onPress={() => moveAttachment(index, 1)}
                />
              ) : null}
              <IconButton
                label={`Remove ${attachment.filename}`}
                role="delete"
                onPress={() => removeAttachment(attachment.localId)}
              />
            </View>
            <TextField
              value={attachment.altText}
              onChangeText={(text) => setAttachmentAlt(attachment.localId, text)}
              accessibilityLabel={`Alt text for ${attachment.filename}`}
              placeholder={
                attachment.mimeType.startsWith("video/")
                  ? "Describe this video"
                  : "Describe this image"
              }
              multiline
              textAlignVertical="top"
              style={{ paddingVertical: spacing.medium }}
            />
          </View>
        </View>
      ))}
    </View>
  );
}

function ComposerScheduleDrawer({
  open,
  onDismiss,
  draft,
  delivery,
  hasDestinations,
  actionError,
}: {
  open: boolean;
  onDismiss: () => void;
  draft: ComposerState["draft"];
  delivery: ComposerState["delivery"];
  hasDestinations: boolean;
  actionError: string | null;
}) {
  const { scheduledAt, setScheduledAt, markEditorDirty } = draft;
  const [suggested] = useState(nextHour);
  const shown = scheduledAt ?? suggested;
  if (!open) return null;
  return (
    <BottomDrawer compact open title="Publish time" onDismiss={onDismiss}>
      <SchedulePicker
        value={shown}
        onChange={(date) => {
          markEditorDirty();
          setScheduledAt(date);
        }}
      />
      <View style={styles.footerActions}>
        <Button
          title="Next open slot"
          intent="ordinary"
          onPress={() => delivery.run("next-slot", { onSlot: setScheduledAt })}
          loading={delivery.pending === "next-slot"}
          style={styles.footerAction}
        />
        {scheduledAt ? (
          <Button
            title="Clear time"
            intent="quiet"
            onPress={() => {
              markEditorDirty();
              setScheduledAt(null);
              onDismiss();
            }}
            style={styles.footerAction}
          />
        ) : null}
      </View>
      {actionError ? <QueryNotice message={actionError} /> : null}
      <Button
        title={
          isPast(shown)
            ? "Choose a later time"
            : `Schedule for ${formatDateTime(shown.toISOString())}`
        }
        intent="focal"
        onPress={() => {
          // The footer shows progress and errors, next to the accounts that cause them.
          markEditorDirty();
          setScheduledAt(shown);
          onDismiss();
          delivery.run("schedule", { when: shown });
        }}
        disabled={delivery.pending !== null || !hasDestinations || isPast(shown)}
      />
    </BottomDrawer>
  );
}

function selectedSetLabel(
  sets: { id: string; name?: string | null }[],
  selectedSetId: string,
  accountCount: number,
  attentionCount = 0,
): string {
  const base = destinationSummaryLabel(
    sets.find((set) => set.id === selectedSetId)?.name,
    accountCount,
  );
  if (attentionCount <= 0) return base;
  return `${base} · ${attentionCount} need${attentionCount === 1 ? "s" : ""} attention`;
}

/** What to fix before this post can go out, each thing once, in the words of its network. */
function PostProblems({
  accountIds,
  accounts,
  readiness,
}: {
  accountIds: readonly string[];
  accounts: AccountsQuery["data"];
  readiness: ComposerState["readiness"]["readinessByAccount"];
}) {
  const { colors, spacing } = useNativeTheme().manifest;
  const problems = [
    ...new Set(
      accountIds.flatMap((id) => {
        const account = accounts?.find((item) => item.id === id);
        if (!account || !readiness[id]) return [];
        return destinationProblems(readiness[id]).map(
          (problem) => `${platformLabel(account.platform)}: ${problem}`,
        );
      }),
    ),
  ];
  if (!problems.length) return null;
  const more = problems.length - SHOWN_PROBLEMS;
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: spacing.extraSmall }}>
      {problems.slice(0, SHOWN_PROBLEMS).map((problem) => (
        <BodyText key={problem} style={{ color: colors.error }}>
          {problem}
        </BodyText>
      ))}
      {more > 0 ? <BodyText>{`${more} more under Post to`}</BodyText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  coldState: {
    paddingHorizontal: 20,
    paddingTop: 72,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  headerSide: {
    flex: 1,
    flexDirection: "row",
  },
  headerEnd: {
    alignItems: "center",
    justifyContent: "flex-end",
  },
  headerCancel: {
    paddingHorizontal: 12,
  },
  headerDone: {
    paddingHorizontal: 12,
  },
  content: {
    paddingTop: 8,
    paddingBottom: 24,
  },
  attachRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  attachmentDetails: {
    flex: 1,
    minWidth: 0,
  },
  attachmentActions: {
    alignItems: "center",
    flexDirection: "row",
  },
  thumbWrap: {
    width: 88,
    height: 88,
  },
  thumb: {
    width: 88,
    height: 88,
    borderRadius: 10,
  },
  thumbPlaceholder: {
    alignItems: "center",
    justifyContent: "center",
  },
  thumbOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  customizeButton: {
    minHeight: 48,
    paddingHorizontal: 8,
  },
  footerActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  footerAction: {
    flexGrow: 1,
    flexBasis: 140,
  },
});
