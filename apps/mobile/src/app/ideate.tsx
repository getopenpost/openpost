import { useIdeateBuild } from "@/lib/ideate/use-ideate-build";
import { takeScratchpadEntry } from "@/lib/scratchpad";
import { useState } from "react";
import { ActivityIndicator, ScrollView, Switch, View } from "react-native";
import { Stack, useLocalSearchParams } from "expo-router";
import { BodyText, Button, Card, ContentTitle, Screen, TextField } from "@/components/ui";
import { DelayedQueryPlaceholder, InitialQueryError } from "@/components/query-state";
import { BottomDrawer } from "@/components/bottom-drawer";
import { DestinationChooser } from "@/components/destination-chooser";
import { IdeateOption } from "@/components/ideate-option";
import { useWorkspaceId, useWorkspaceCapabilities } from "@/lib/queries";
import { destinationSummaryLabel } from "@/lib/destination-selection";
import { MAX_MOBILE_ATTACHMENT_COUNT } from "@/lib/media";
import { useNativeTheme } from "@/theme";

export default function IdeateScreen() {
  const workspaceId = useWorkspaceId();
  const workspace = useWorkspaceCapabilities();
  if (!workspace?.can_edit)
    return (
      <Screen>
        <BodyText>This Workspace is read-only for your role.</BodyText>
      </Screen>
    );
  return workspaceId ? (
    <IdeateWorkspace key={workspaceId} workspaceId={workspaceId} />
  ) : (
    <Screen>
      <BodyText>Select a Workspace first.</BodyText>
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
  const { colors, spacing } = useNativeTheme().manifest;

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
  } = useIdeateBuild(workspaceId, entry && "idea" in entry ? entry : params);
  const [contextOpen, setContextOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [destinationsOpen, setDestinationsOpen] = useState(false);
  const progress =
    build?.phase === "sources"
      ? "Reading your context…"
      : build?.phase === "directing"
        ? "Choosing four treatments…"
        : build?.phase === "reviewing"
          ? "Reviewing the posts…"
          : "Writing four posts…";
  return (
    <Screen safeTop={false}>
      <Stack.Screen
        options={{
          title: "Write with AI",
          headerShown: true,
          headerBackTitle: "Back",
        }}
      />
      <ScrollView
        contentContainerStyle={{
          padding: spacing.large,
          gap: spacing.large,
          paddingBottom: spacing.extraLarge,
        }}
        keyboardShouldPersistTaps="handled"
      >
        {error ? (
          <BodyText accessibilityRole="alert" style={{ color: colors.error }}>
            {error}
          </BodyText>
        ) : null}
        {accounts.isPending || sets.isPending || restoring || (buildId && buildQuery.isPending) ? (
          <DelayedQueryPlaceholder pending shape="editor" />
        ) : null}
        {accounts.isError || sets.isError ? (
          <InitialQueryError
            title="Could not load destinations"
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
        {editingIdea ? (
          <View style={{ gap: spacing.medium }}>
            <ContentTitle>What do you want to post about?</ContentTitle>
            <TextField
              value={idea}
              onChangeText={setIdea}
              editable={!disabled}
              multiline
              textAlignVertical="top"
              placeholder="An idea, a point, or something you just shipped…"
              accessibilityLabel="Your idea"
              style={{ minHeight: 136 }}
              maxLength={12000}
            />
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: spacing.small,
              }}
            >
              <Button
                title={uploading ? "Attaching…" : "Attach"}
                icon="gallery"
                intent="ordinary"
                onPress={() => void attach()}
                disabled={disabled || assets.length >= MAX_MOBILE_ATTACHMENT_COUNT}
              />
              <Button
                title={destinationSummaryLabel(summarySetName, fullSelection.length)}
                intent="ordinary"
                onPress={() => setDestinationsOpen(true)}
                disabled={disabled}
              />
            </View>
            {!accountIds.length && accounts.data ? (
              <BodyText>Select at least one account.</BodyText>
            ) : null}
            {assets.map((asset) => (
              <View key={asset.id} style={{ gap: spacing.small }}>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: spacing.small,
                  }}
                >
                  <BodyText style={{ flex: 1 }}>{asset.name}</BodyText>
                  <Button
                    title={`Remove ${asset.name}`}
                    intent="quiet"
                    onPress={() =>
                      setAssets((previous) => previous.filter((item) => item.id !== asset.id))
                    }
                    disabled={disabled}
                  />
                </View>
                <View
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    gap: spacing.small,
                  }}
                >
                  <BodyText style={{ flex: 1 }}>May appear in a post</BodyText>
                  <Switch
                    accessibilityLabel={`Allow ${asset.name} in a post`}
                    disabled={disabled}
                    value={asset.mayPublish}
                    onValueChange={(mayPublish) =>
                      setAssets((previous) =>
                        previous.map((item) =>
                          item.id === asset.id ? { ...item, mayPublish } : item,
                        ),
                      )
                    }
                  />
                </View>
              </View>
            ))}
            <Button
              title="Voice and context"
              intent="quiet"
              accessibilityState={{ expanded: contextOpen }}
              onPress={() => setContextOpen((value) => !value)}
              disabled={disabled}
            />
            {contextOpen ? (
              <View style={{ gap: spacing.small }}>
                <Button
                  title={`Voice: ${voices.data?.find((voice) => voice.id === voiceId)?.name ?? "Account defaults"}`}
                  intent="ordinary"
                  onPress={() => setVoiceOpen(true)}
                  disabled={disabled}
                />
                {voices.isError ? (
                  <BodyText>Voice choices could not load. Account defaults still apply.</BodyText>
                ) : null}
                <TextField
                  value={notes}
                  onChangeText={setNotes}
                  multiline
                  editable={!disabled}
                  accessibilityLabel="Extra context"
                  placeholder="Extra context or direction, optional"
                />
              </View>
            ) : null}
            <Button
              title="Give me four posts"
              icon="sparkles"
              intent="focal"
              onPress={generate}
              disabled={
                disabled || !idea.trim() || !accountIds.length || accounts.isError || sets.isError
              }
              loading={busy}
            />
          </View>
        ) : (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: spacing.small,
            }}
          >
            <BodyText numberOfLines={2} style={{ flex: 1 }}>
              {idea}
            </BodyText>
            <Button
              title="Edit idea"
              intent="quiet"
              style={{ width: 112 }}
              onPress={() => setEditingBuildId(build?.id ?? null)}
              disabled={disabled}
            />
          </View>
        )}
        {running ? (
          <Card style={{ gap: spacing.small }} accessibilityLiveRegion="polite">
            <ActivityIndicator color={colors.primary} />
            <BodyText>{progress}</BodyText>
            <Button
              title="Cancel generation"
              intent="quiet"
              disabled={busy}
              onPress={cancelBuild}
            />
          </Card>
        ) : null}
        {build?.state === "failed" ? (
          <Card style={{ gap: spacing.small }}>
            <BodyText accessibilityRole="alert">
              {build.error_message || "These posts could not be generated."}
            </BodyText>
            <Button title="Retry generation" onPress={retryBuild} disabled={busy} />
          </Card>
        ) : null}
        {build?.state === "committed" && build.publication_id ? (
          <Button title="Open draft" onPress={() => openDraft(build.publication_id!)} />
        ) : null}
        {options.length ? (
          <View style={{ gap: spacing.large }}>
            <BodyText>Choose a post. You can edit it before publishing.</BodyText>
            {options.map((option) => (
              <IdeateOption
                key={option.id}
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
      </ScrollView>
      <BottomDrawer
        open={destinationsOpen}
        title="Social Set"
        onDismiss={() => setDestinationsOpen(false)}
      >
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
          onConfirm={() => setDestinationsOpen(false)}
        />
      </BottomDrawer>
      <BottomDrawer open={voiceOpen} title="Voice" onDismiss={() => setVoiceOpen(false)}>
        <View style={{ gap: spacing.small }}>
          <Button
            title="Account defaults"
            intent="ordinary"
            onPress={() => {
              setVoiceId("");
              setVoiceOpen(false);
            }}
          />
          {(voices.data ?? []).map((voice) => (
            <Button
              key={voice.id}
              title={voice.name}
              intent="ordinary"
              onPress={() => {
                setVoiceId(voice.id);
                setVoiceOpen(false);
              }}
            />
          ))}
        </View>
      </BottomDrawer>
    </Screen>
  );
}
