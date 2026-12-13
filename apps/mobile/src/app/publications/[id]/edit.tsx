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
import DateTimePicker from "@react-native-community/datetimepicker";
import { type ReactNode, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";

import {
  BodyText,
  Button,
  ContentSection,
  IconButton,
  Screen,
  StatusBadge,
  TextField,
} from "@/components/ui";
import { DelayedQueryPlaceholder, InitialQueryError, QueryNotice } from "@/components/query-state";
import { CelebrationBurst } from "@/components/celebration-burst";
import { DitherPanel } from "@/components/dither-panel";
import { BottomDrawer } from "@/components/bottom-drawer";
import { ThemeIcon } from "@/components/theme-icon";
import { ProtectedIcon } from "@/components/protected-icon";
import { applyPickerValue, firstPickerStep, type PickerStep } from "@/lib/date-time-picker";
import { destinationSummaryLabel } from "@/lib/destination-selection";
import {
  destinationIssueMessages,
  destinationNeedsAttention,
  type ResolvedDestinationCapability,
} from "@/lib/destination-readiness";
import { formatDateTime, platformLabel } from "@/lib/format";
import {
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

  if (publication.isPending && !publication.data) {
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
  const { draft, media, readiness, delivery, generation, destinations, actionError } =
    usePublicationComposer({
      publication: pub,
      accounts,
      socialSets,
      id,
      buildOnOpen,
      celebrateOnOpen,
    });
  const { snapshot, body, scheduledAt } = draft;
  const { selectedIds, hasDestinations, activeSocialSetId, toggleAccount, applySocialSet } =
    destinations;
  const canDeliver = hasDestinations && !destinations.hasSavedWhatsApp;
  const missingCatalogs = (draft.selectionTouched ? [accounts] : [accounts, socialSets]).filter(
    (query) => query.data === undefined,
  );
  const destinationsOffline = missingCatalogs.some((query) => query.fetchStatus === "paused");
  const { statusMessage, celebrationTrigger } = generation;
  const { selectedNotices, readinessByAccount, readinessError, retryReadiness, attentionCount } =
    readiness;
  const [destinationDrawerOpen, setDestinationDrawerOpen] = useState(false);
  const [scheduleDrawerOpen, setScheduleDrawerOpen] = useState(false);
  const [expandedAccount, setExpandedAccount] = useState<string | null>(null);
  const isScheduled = snapshot.status === "scheduled" || snapshot.status === "publishing";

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
    if (!capability) return null;
    const postingAs = capability.posting_as?.trim();
    const attention = destinationNeedsAttention(capability);
    if (!postingAs && !attention) return null;
    return (
      <>
        {postingAs ? <BodyText numberOfLines={1}>{`Posting to ${postingAs}`}</BodyText> : null}
        {attention ? (
          <BodyText accessibilityRole="alert" numberOfLines={2} style={{ color: colors.error }}>
            {readinessSummary(capability)}
          </BodyText>
        ) : null}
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
      <Stack.Screen options={{ headerShown: false }} />
      <View style={[styles.modalHeader, { borderBottomColor: colors.outlineVariant }]}>
        <Button title="Cancel" intent="quiet" onPress={() => router.back()} />
        <StatusBadge status={snapshot.status} />
        <Button
          title="Done"
          intent="quiet"
          loading={delivery.pending === "save"}
          disabled={!destinations.resolved}
          accessibilityHint="Save draft and close the editor"
          onPress={() => delivery.run("save")}
        />
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {(snapshot.renditions ?? []).flatMap((rendition) =>
          (rendition.segments ?? []).flatMap((segment) => {
            const requirement = attachmentRequirement(segment.settings);
            return requirement &&
              !(segment.media ?? []).some((media) =>
                media.mime_type.startsWith(`${requirement.kind}/`),
              )
              ? [
                  <ContentSection key={segment.id}>
                    <BodyText style={{ color: colors.onSurface }}>
                      {requirement.kind === "video" ? "Demo video needed" : "Image needed"}
                    </BodyText>
                    <BodyText>{requirement.brief}</BodyText>
                    <BodyText>Add it using Photos before publishing.</BodyText>
                  </ContentSection>,
                ]
              : [];
          }),
        )}
        {statusMessage ? (
          <ContentSection accessibilityRole="alert">
            <BodyText
              style={[
                typography.labelLarge,
                { color: colors.status.published, textAlign: "center" },
              ]}
            >
              {statusMessage}
            </BodyText>
          </ContentSection>
        ) : null}
        {actionError ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {actionError}
          </BodyText>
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
        {!destinations.resolved ? (
          destinationsOffline || missingCatalogs.some((query) => query.isError) ? (
            <QueryNotice
              message="Could not load destinations. You can keep editing while you retry."
              offline={destinationsOffline}
              retry={() => missingCatalogs.forEach((query) => void query.refetch())}
            />
          ) : (
            <BodyText accessibilityLiveRegion="polite">Loading destinations…</BodyText>
          )
        ) : null}

        <ComposerText
          draft={draft}
          media={media}
          generation={generation}
          hasDestinations={hasDestinations}
        />
        <ComposerAttachmentList attachments={draft.attachments} media={media} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Choose Social Set and destinations"
          onPress={() => setDestinationDrawerOpen(true)}
        >
          {({ pressed }) => (
            <ContentSection
              style={[
                styles.settingCard,
                {
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderBottomColor: colors.outlineVariant,
                },
                pressed && { opacity: 0.65 },
              ]}
            >
              <View style={styles.settingIcon}>
                <ThemeIcon role="account" size={22} tintColor={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[typography.titleMedium, { color: colors.onSurface }]}>
                  Social Set
                </Text>
                <BodyText numberOfLines={1}>
                  {selectedSetLabel(
                    socialSets.data ?? [],
                    activeSocialSetId,
                    selectedIds.length,
                    attentionCount,
                  )}
                </BodyText>
              </View>
              <ThemeIcon role="disclosure" size={20} tintColor={colors.onSurfaceVariant} />
            </ContentSection>
          )}
        </Pressable>
        <ComposerLinks
          draft={draft}
          accounts={accounts.data ?? []}
          accountIds={selectedIds}
          disabled={delivery.pending !== null}
          onChooseAccounts={() => setDestinationDrawerOpen(true)}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Choose a custom publishing time"
          onPress={() => setScheduleDrawerOpen(true)}
        >
          {({ pressed }) => (
            <ContentSection
              style={[
                styles.settingCard,
                {
                  borderBottomWidth: StyleSheet.hairlineWidth,
                  borderBottomColor: colors.outlineVariant,
                },
                pressed && { opacity: 0.65 },
              ]}
            >
              <View style={styles.settingIcon}>
                <ThemeIcon role="calendar" size={22} tintColor={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[typography.titleMedium, { color: colors.onSurface }]}>
                  Publish time
                </Text>
                <BodyText>
                  {scheduledAt
                    ? formatDateTime(scheduledAt.toISOString())
                    : "Use the next open slot"}
                </BodyText>
              </View>
              <ThemeIcon role="disclosure" size={20} tintColor={colors.onSurfaceVariant} />
            </ContentSection>
          )}
        </Pressable>

        {renderPublishNotices()}
        {destinations.hasSavedWhatsApp ? (
          <BodyText>Remove WhatsApp from destinations before publishing or scheduling.</BodyText>
        ) : null}

        <View style={styles.footer}>
          {snapshot.status !== "published" && snapshot.status !== "publishing" ? (
            <Button
              title="Publish now"
              intent="ordinary"
              onPress={() => delivery.run("publish")}
              disabled={delivery.pending === "publish" || !canDeliver}
            />
          ) : null}
          <Button
            title="Delete draft"
            intent="destructive"
            onPress={() =>
              Alert.alert("Delete draft?", "This cannot be undone.", [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Delete",
                  style: "destructive",
                  onPress: () => delivery.run("delete"),
                },
              ])
            }
            disabled={delivery.pending === "delete"}
          />
        </View>
      </ScrollView>
      {!isScheduled ? (
        <View
          style={[
            styles.stickyFooter,
            {
              backgroundColor: colors.background,
              borderTopColor: colors.outlineVariant,
            },
          ]}
        >
          <Button
            title="Queue next slot"
            intent="focal"
            onPress={() => delivery.run("queue")}
            disabled={delivery.pending === "queue" || !canDeliver || !body.trim()}
            loading={delivery.pending === "queue"}
            style={{ flex: 1 }}
          />
          <IconButton
            label="Choose publishing time"
            role="calendar"
            onPress={() => setScheduleDrawerOpen(true)}
          />
        </View>
      ) : null}

      {destinationDrawerOpen ? (
        <BottomDrawer open title="Social Set" onDismiss={() => setDestinationDrawerOpen(false)}>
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
  const { spacing } = useNativeTheme().manifest;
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
    <View style={{ gap: spacing.small }}>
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

      {mobileRenditionTextFields(snapshot, accountId).map((field, index, fields) => (
        <View key={field.key} style={{ gap: spacing.extraSmall }}>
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
  const { spacing } = useNativeTheme().manifest;
  const { snapshot, body, setBody, canonicalTextEdits, setCanonicalTextEdits, markEditorDirty } =
    draft;
  const { appendAttachments, pickFromLibrary, takePhoto } = media;
  const { generatePost } = generation;
  const firstKey = snapshot.segments?.[0]?.id ?? "first";
  return (
    <DitherPanel style={{ backgroundColor: "transparent", borderWidth: 0, padding: 0 }}>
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
        placeholder="What do you want to say?"
        onImages={(images, focus) => appendAttachments(images, focus)}
      />
      {(snapshot.segments ?? []).slice(1).map((segment, index) => (
        <View key={segment.id} style={{ gap: spacing.extraSmall }}>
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
          style={{ flex: 1, minWidth: 96 }}
        />
      </View>
    </DitherPanel>
  );
}

function ComposerAttachmentList({
  attachments,
  media,
}: {
  attachments: ComposerState["draft"]["attachments"];
  media: ComposerState["media"];
}) {
  const { colors, editor } = useNativeTheme().manifest;
  const { setAttachmentAlt, moveAttachment, removeAttachment } = media;
  return (
    <View style={styles.attachmentList}>
      {attachments.map((attachment, index) => (
        <View
          key={attachment.localId}
          style={[
            styles.attachmentRow,
            {
              backgroundColor: colors.surface,
              borderColor: colors.outlineVariant,
            },
          ]}
        >
          <View style={styles.thumbWrap}>
            {attachment.uri && attachment.mimeType.startsWith("image/") ? (
              <MediaImage uri={attachment.uri} size="md" style={styles.thumb} contentFit="cover" />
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
            <BodyText numberOfLines={1} style={{ color: colors.onSurface }}>
              {attachment.filename}
            </BodyText>
            <TextField
              value={attachment.altText}
              onChangeText={(text) => setAttachmentAlt(attachment.localId, text)}
              accessibilityLabel={`Alt text for ${attachment.filename}`}
              placeholder="Describe this media for people who cannot see it"
              multiline
              textAlignVertical="top"
              style={styles.altField}
            />
            <View style={styles.attachmentActions}>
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
                color={colors.error}
                onPress={() => removeAttachment(attachment.localId)}
              />
            </View>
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
  const { colors, typography } = useNativeTheme().manifest;
  const { scheduledAt, setScheduledAt, markEditorDirty } = draft;
  const [pickerStep, setPickerStep] = useState<PickerStep | null>(null);
  if (!open) return null;
  return (
    <BottomDrawer open title="Publish time" onDismiss={onDismiss}>
      <ContentSection style={styles.scheduleCard}>
        <Text style={[typography.titleMedium, { color: colors.onSurface }]}>
          {scheduledAt ? formatDateTime(scheduledAt.toISOString()) : "Not scheduled"}
        </Text>
        <View style={styles.scheduleActions}>
          <Button
            title={pickerStep ? "Hide picker" : "Pick date and time"}
            intent="ordinary"
            onPress={() =>
              setPickerStep((current) =>
                current ? null : firstPickerStep(Platform.OS === "android" ? "android" : "ios"),
              )
            }
          />
          <Button
            title="Use next slot"
            intent="ordinary"
            onPress={() =>
              delivery.run("next-slot", (date) => {
                setScheduledAt(date);
                setPickerStep(null);
              })
            }
            loading={delivery.pending === "next-slot"}
          />
          {scheduledAt ? (
            <Button
              title="Clear"
              intent="quiet"
              onPress={() => {
                markEditorDirty();
                setScheduledAt(null);
              }}
            />
          ) : null}
        </View>
        {pickerStep ? (
          <DateTimePicker
            value={scheduledAt ?? nextHour()}
            mode={pickerStep}
            onChange={(event, date) => {
              if (event.type !== "set" || !date) {
                setPickerStep(null);
                return;
              }
              const result = applyPickerValue(scheduledAt ?? nextHour(), date, pickerStep);
              markEditorDirty();
              setScheduledAt(result.value);
              setPickerStep(result.nextStep);
            }}
          />
        ) : null}
      </ContentSection>
      {actionError ? <QueryNotice message={actionError} /> : null}
      <Button
        title="Schedule and queue"
        intent="focal"
        onPress={() => delivery.run("schedule")}
        disabled={!scheduledAt || delivery.pending === "schedule" || !hasDestinations}
        loading={delivery.pending === "schedule"}
      />
    </BottomDrawer>
  );
}

function nextHour(): Date {
  const date = new Date();
  date.setHours(date.getHours() + 1, 0, 0, 0);
  return date;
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

function readinessSummary(capability: ResolvedDestinationCapability): string {
  const messages = destinationIssueMessages(capability);
  if (messages.length === 0) return "Needs attention";
  const first = messages[0];
  return messages.length > 1 ? `${first} (+${messages.length - 1} more)` : first;
}

const styles = StyleSheet.create({
  coldState: {
    paddingHorizontal: 20,
    paddingTop: 72,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingTop: 4,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  content: {
    padding: 16,
    gap: 12,
    paddingBottom: 120,
  },
  writingField: {
    minHeight: 168,
    paddingHorizontal: 0,
    paddingTop: 4,
  },
  attachRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  attachmentList: {
    gap: 8,
  },
  attachmentRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 80,
    padding: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  attachmentDetails: {
    flex: 1,
    gap: 2,
  },
  attachmentActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    minHeight: 48,
  },
  altField: {
    marginTop: 4,
    minHeight: 40,
  },
  thumbWrap: {
    width: 64,
    height: 64,
  },
  thumb: {
    width: 64,
    height: 64,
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
  overrideField: {
    marginTop: 4,
    minHeight: 112,
    paddingTop: 12,
  },
  customizeButton: {
    minHeight: 48,
    paddingHorizontal: 8,
  },
  settingCard: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    minHeight: 68,
  },
  settingIcon: {
    alignItems: "center",
    height: 42,
    justifyContent: "center",
    width: 42,
  },
  scheduleCard: {
    gap: 10,
  },
  scheduleActions: {
    flexDirection: "row",
    gap: 8,
    flexWrap: "wrap",
  },
  footer: {
    gap: 10,
    marginTop: 8,
  },
  stickyFooter: {
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    bottom: 0,
    flexDirection: "row",
    gap: 10,
    left: 0,
    paddingBottom: 10,
    paddingHorizontal: 20,
    paddingTop: 10,
    position: "absolute",
    right: 0,
  },
});
