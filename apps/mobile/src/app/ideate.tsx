import { Stack, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Switch, View } from "react-native";
import { KeyboardStickyView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BottomDrawer } from "@/components/bottom-drawer";
import { DestinationChooser } from "@/components/destination-chooser";
import { FormScrollView } from "@/components/form-scroll-view";
import { AIProblem, AIWaiting } from "@/components/ideas/ai-states";
import { aiIsMissing, buildProgress } from "@/components/ideas/ai-words";
import { IdeateOption } from "@/components/ideate-option";
import { NativeText } from "@/components/native-text";
import { PressableRow, RadioRow, RowGroup } from "@/components/pressable-row";
import { DelayedQueryPlaceholder, InitialQueryError } from "@/components/query-state";
import { RoundButton } from "@/components/round-button";
import { BodyText, Button, EmptyState, IconButton, Screen, TextField } from "@/components/ui";
import { useIdeateBuild } from "@/lib/ideate/use-ideate-build";
import { MAX_MOBILE_ATTACHMENT_COUNT } from "@/lib/media";
import { useWorkspaceCapabilities, useWorkspaceId } from "@/lib/queries";
import { takeScratchpadEntry } from "@/lib/scratchpad";
import { useNativeTheme } from "@/theme";

export default function IdeateScreen() {
  const workspaceId = useWorkspaceId();
  const workspace = useWorkspaceCapabilities();
  if (!workspace?.can_edit)
    return (
      <Screen safeTop={false}>
        <EmptyState title="Editors and admins can write with AI" />
      </Screen>
    );
  return workspaceId ? (
    <IdeateWorkspace key={workspaceId} workspaceId={workspaceId} />
  ) : (
    <Screen safeTop={false}>
      <EmptyState title="Choose a workspace first" />
    </Screen>
  );
}

function IdeateWorkspace({ workspaceId }: { workspaceId: string }) {
  const params = useLocalSearchParams<{
    idea?: string;
    scratchpad?: string;
    build?: string;
    attachments?: string;
  }>();
  const [entry] = useState(() => takeScratchpadEntry(workspaceId, params.scratchpad));
  const { colors, spacing, typography } = useNativeTheme().manifest;

  const {
    accounts,
    sets,
    voices,
    build,
    buildId,
    buildQuery,
    running,
    idea,
    setIdea,
    notes,
    setNotes,
    voiceId,
    setVoiceId,
    activeSetId,
    setSocialSetId,
    fullSelection,
    setSelected,
    accountIds,
    summarySetName,
    assets,
    setAssets,
    disabled,
    options,
    busy,
    uploading,
    selectingId,
    restoring,
    editingIdea,
    setEditingBuildId,
    error,
    attach,
    generate,
    choose,
    openDraft,
    cancelBuild,
    retryBuild,
  } = useIdeateBuild(workspaceId, entry && "idea" in entry ? { ...params, ...entry } : params);
  const [sheet, setSheet] = useState<"accounts" | "voice" | "files" | null>(null);
  const [dock, setDock] = useState(0);
  const insets = useSafeAreaInsets();
  const closeSheet = () => setSheet(null);
  const loading =
    accounts.isPending || sets.isPending || restoring || Boolean(buildId && buildQuery.isPending);
  const writing = editingIdea && !running && !loading;
  const unconfigured = aiIsMissing(error);
  const voice = voices.data?.find(({ id }) => id === voiceId)?.name;
  const noAccounts = Boolean(accounts.data) && !accountIds.length;
  const draftId = build?.state === "committed" ? build.publication_id : undefined;
  return (
    <Screen safeTop={false}>
      <Stack.Screen options={{ title: "Write with AI", headerShown: true }} />
      <FormScrollView
        bottomOffset={dock + spacing.large}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: 24,
          paddingBottom: spacing.extraLarge + (writing ? 0 : insets.bottom),
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
        }}
        style={{ flex: 1 }}
      >
        <DelayedQueryPlaceholder pending={loading} shape="editor" />
        {accounts.isError || sets.isError ? (
          <InitialQueryError
            title="Could not load your accounts"
            message="Check your connection and try again."
            retry={() => {
              void accounts.refetch();
              void sets.refetch();
            }}
          />
        ) : null}
        {buildQuery.isError ? (
          <InitialQueryError
            title="Could not load these posts"
            message={
              buildQuery.error instanceof Error
                ? buildQuery.error.message
                : "Check your connection and try again."
            }
            retry={() => void buildQuery.refetch()}
          />
        ) : null}
        {unconfigured ? (
          <AIProblem
            title="AI is not set up on this server"
            detail="Whoever runs it can add an AI provider. Your idea stays here."
          />
        ) : build?.state === "failed" && !running ? (
          <AIProblem
            title="Your posts were not written"
            detail={build.error_message || "Something went wrong on the server."}
            action={{ busy, label: "Try again", onPress: retryBuild }}
          />
        ) : build?.state === "cancelled" ? (
          <BodyText accessibilityLiveRegion="polite">Stopped. Nothing was saved.</BodyText>
        ) : null}
        {writing ? (
          <>
            <TextField
              accessibilityLabel="Your idea"
              autoFocus={!idea && !build}
              editable={!disabled}
              maxLength={12000}
              multiline
              onChangeText={setIdea}
              placeholder="What do you want to post about?"
              style={[
                typography.bodyLarge,
                {
                  backgroundColor: "transparent",
                  borderBottomWidth: 0,
                  borderWidth: 0,
                  fontSize: 21,
                  lineHeight: 29,
                  minHeight: 168,
                  paddingHorizontal: 0,
                },
              ]}
              textAlignVertical="top"
              value={idea}
            />
            <RowGroup>
              <PressableRow
                chevron
                icon="account"
                title="Post to"
                value={
                  fullSelection.length
                    ? (summarySetName ??
                      `${fullSelection.length} ${fullSelection.length === 1 ? "account" : "accounts"}`)
                    : "Choose"
                }
                onPress={() => setSheet("accounts")}
                disabled={disabled}
              />
              <PressableRow
                chevron
                icon="edit"
                title="Voice and context"
                value={voice ?? (notes.trim() ? "Added" : undefined)}
                onPress={() => setSheet("voice")}
                disabled={disabled}
              />
              <PressableRow
                chevron
                icon="image"
                title="Photos and video"
                value={uploading ? "Uploading" : assets.length ? String(assets.length) : undefined}
                onPress={() => (assets.length ? setSheet("files") : void attach())}
                disabled={disabled}
              />
            </RowGroup>
          </>
        ) : loading ? null : (
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: spacing.small }}>
            <NativeText
              numberOfLines={4}
              style={[
                typography.bodyLarge,
                { color: colors.onSurface, flex: 1, fontSize: 21, lineHeight: 29 },
              ]}
            >
              {idea}
            </NativeText>
            {running ? null : (
              <RoundButton
                icon="edit"
                label="Edit idea"
                onPress={() => setEditingBuildId(build?.id ?? null)}
                disabled={disabled}
              />
            )}
          </View>
        )}
        {error && !unconfigured && !writing ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {error}
          </BodyText>
        ) : null}
        {running ? (
          <AIWaiting busy={busy} onCancel={cancelBuild} progress={buildProgress(build)} />
        ) : null}
        {draftId ? (
          <Button
            title="Open draft"
            intent="focal"
            disabled={busy}
            onPress={() => openDraft(draftId)}
          />
        ) : null}
        {options.length ? (
          <View style={{ gap: 10 }}>
            {options.map((option) => (
              <IdeateOption
                key={`${buildId}:${option.id}`}
                workspaceId={workspaceId}
                option={option}
                selecting={selectingId === option.id}
                sources={build?.result?.sources ?? []}
                busy={disabled}
                onUse={choose}
              />
            ))}
          </View>
        ) : null}
      </FormScrollView>
      {writing ? (
        <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom }}>
          <View
            onLayout={(event) => setDock(event.nativeEvent.layout.height)}
            style={{
              backgroundColor: colors.background,
              gap: spacing.small,
              paddingBottom: insets.bottom + spacing.small,
              paddingHorizontal: spacing.large,
              paddingTop: spacing.small,
            }}
          >
            {error && !unconfigured ? (
              <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
                {error}
              </BodyText>
            ) : null}
            <Button
              title={noAccounts ? "Choose accounts" : "Write four posts"}
              icon={noAccounts ? undefined : "sparkles"}
              intent="focal"
              onPress={noAccounts ? () => setSheet("accounts") : generate}
              disabled={
                disabled || (!noAccounts && (!idea.trim() || accounts.isError || sets.isError))
              }
              loading={busy}
              style={{ minHeight: 52 }}
            />
          </View>
        </KeyboardStickyView>
      ) : null}
      <BottomDrawer open={sheet === "accounts"} title="Post to" onDismiss={closeSheet}>
        <DestinationChooser
          accounts={accounts}
          socialSets={sets}
          selectedIds={fullSelection}
          activeSetId={activeSetId}
          onApplySet={(setId, accountIds) => {
            setSocialSetId(setId);
            setSelected(accountIds);
          }}
          onToggle={(accountId) => {
            setSocialSetId("");
            setSelected(
              fullSelection.includes(accountId)
                ? fullSelection.filter((id) => id !== accountId)
                : [...fullSelection, accountId],
            );
          }}
          onConfirm={closeSheet}
        />
      </BottomDrawer>
      <BottomDrawer open={sheet === "voice"} title="Voice and context" onDismiss={closeSheet}>
        <TextField
          value={notes}
          onChangeText={setNotes}
          multiline
          accessibilityLabel="Context"
          placeholder="Facts, links or a direction to follow"
          style={{ minHeight: 96, paddingVertical: spacing.medium }}
          textAlignVertical="top"
        />
        <RowGroup accessibilityRole="radiogroup" accessibilityLabel="Voice" title="Voice">
          <RadioRow title="Each account’s own" selected={!voiceId} onPress={() => setVoiceId("")} />
          {(voices.data ?? []).map((item) => (
            <RadioRow
              key={item.id}
              title={item.name}
              selected={item.id === voiceId}
              onPress={() => setVoiceId(item.id)}
            />
          ))}
        </RowGroup>
        {voices.isError ? (
          <BodyText>Your voices could not load. Each account’s own still applies.</BodyText>
        ) : null}
      </BottomDrawer>
      <BottomDrawer
        open={sheet === "files" && assets.length > 0}
        title="Photos and video"
        onDismiss={closeSheet}
      >
        <BodyText>AI can look at these. Turn one on to let it into a post.</BodyText>
        <RowGroup>
          {assets.map((asset) => (
            <View
              key={asset.id}
              style={{
                alignItems: "center",
                flexDirection: "row",
                gap: spacing.small,
                minHeight: 56,
                paddingStart: spacing.medium,
              }}
            >
              <NativeText
                ellipsizeMode="middle"
                numberOfLines={2}
                style={[typography.bodyLarge, { color: colors.onSurface, flex: 1 }]}
              >
                {asset.name}
              </NativeText>
              <Switch
                hitSlop={8}
                accessibilityLabel={`Allow ${asset.name} in a post`}
                disabled={disabled}
                value={asset.mayPublish}
                onValueChange={(mayPublish) =>
                  setAssets((previous) =>
                    previous.map((item) => (item.id === asset.id ? { ...item, mayPublish } : item)),
                  )
                }
              />
              <IconButton
                label={`Remove ${asset.name}`}
                role="close"
                disabled={disabled}
                onPress={() =>
                  setAssets((previous) => previous.filter((item) => item.id !== asset.id))
                }
              />
            </View>
          ))}
        </RowGroup>
        <Button
          title="Add more"
          icon="add"
          intent="ordinary"
          loading={uploading}
          onPress={() => void attach()}
          disabled={disabled || assets.length >= MAX_MOBILE_ATTACHMENT_COUNT}
        />
      </BottomDrawer>
    </Screen>
  );
}
