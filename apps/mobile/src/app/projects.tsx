import { FormScrollView } from "@/components/form-scroll-view";
import { NativeText as Text } from "@/components/native-text";
import type * as ImagePicker from "expo-image-picker";
import { pickMedia } from "@/lib/media-picker";
import * as Network from "expo-network";
import {
  CameraView,
  useCameraPermissions,
  useMicrophonePermissions,
  type CameraType,
  type VideoQuality,
} from "expo-camera";
import { Segments } from "@/components/segments";
import { countLabel, sentenceCase } from "@/components/analytics-results";
import { IconTile } from "@/components/icon-tile";
import { SwitchRow } from "@/components/menu/switch-row";
import { PressableRow, RowGroup } from "@/components/pressable-row";
import { Stack, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  RefreshControl,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";

import { BodyText, Button, ContentTitle, EmptyState, Screen, TextField } from "@/components/ui";
import { useQuery } from "@tanstack/react-query";
import {
  videoProjectSummariesQueryOptions,
  type VideoProjectSummary,
} from "@openpost/query-catalog";
import { mobileQueryAPI } from "@/lib/query-api";
import { useWorkspaceId } from "@/lib/queries";
import { usePendingAction } from "@/lib/use-pending-action";
import { DelayedQueryPlaceholder, QueryNotice } from "@/components/query-state";
import { errorHaptic, successHaptic } from "@/lib/haptics";
import {
  getAllowCellularVideoUploads,
  setAllowCellularVideoUploads,
} from "@/lib/video-project-upload-preferences";
import {
  pendingVideoCaptureCount,
  queueVideoCapture,
  syncPendingVideoCaptures,
  type VideoCaptureAsset,
} from "@/lib/video-projects";
import { usePullRefresh } from "@/lib/use-pull-refresh";
import { useNativeTheme } from "@/theme";

export default function VideoProjectsScreen() {
  const workspaceId = useWorkspaceId();
  return workspaceId ? <WorkspaceProjects key={workspaceId} workspaceId={workspaceId} /> : null;
}

function WorkspaceProjects({ workspaceId }: { workspaceId: string }) {
  const theme = useNativeTheme();
  const { fontScale } = useWindowDimensions();
  // Side by side while both words fit, one above the other at large text.
  const captureAction = { flexBasis: 130 * fontScale, flexGrow: 1, flexShrink: 1 };
  const { colors, spacing, typography } = theme.manifest;
  const projects = useQuery(videoProjectSummariesQueryOptions(mobileQueryAPI, workspaceId));
  const pullRefresh = usePullRefresh(projects);
  const [pending, setPending] = useState(0);
  const [allowCellularUploads, setAllowCellularUploads] = useState(false);
  const { pending: busy, run } = usePendingAction();
  const preference = usePendingAction();
  const pause = usePendingAction();
  const [message, setMessage] = useState<string | null>(null);
  const [selectedAsset, setSelectedAsset] = useState<VideoCaptureAsset | null>(null);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const [microphonePermission, requestMicrophonePermission] = useMicrophonePermissions();
  const camera = useRef<CameraView>(null);
  const recordingStartedAt = useRef(0);
  const pausedAt = useRef(0);
  const pausedDuration = useRef(0);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<CameraType>("back");
  const [microphoneEnabled, setMicrophoneEnabled] = useState(true);
  const [videoQuality, setVideoQuality] = useState<VideoQuality>("1080p");
  const [recording, setRecording] = useState(false);
  const [recordingPaused, setRecordingPaused] = useState(false);
  const [pauseSupported, setPauseSupported] = useState(false);
  const recordingId = useRef(0);
  const focusRevision = useRef(0);
  const [trimStart, setTrimStart] = useState("0");
  const [trimEnd, setTrimEnd] = useState("0");
  const [rotation, setRotation] = useState<0 | 90 | 180 | 270>(0);
  const [crop, setCrop] = useState<"full" | "square" | "vertical">("full");
  const [muted, setMuted] = useState(false);
  const [gain, setGain] = useState("1");
  const [coverFrame, setCoverFrame] = useState("0");
  const [operation, setOperation] = useState<"save" | "upload" | null>(null);
  const [preferenceReady, setPreferenceReady] = useState(false);
  const refreshPending = useCallback(async () => {
    try {
      setPending(await pendingVideoCaptureCount(workspaceId));
    } catch {
      setMessage("Could not read the videos saved on this device.");
    }
  }, [workspaceId]);

  const resumePendingUploads = useCallback(
    async (state?: Network.NetworkState) => {
      try {
        await syncPendingVideoCaptures(workspaceId, state);
      } catch {
        // The manual upload action explains network and Wi-Fi policy failures.
      } finally {
        await refreshPending();
      }
    },
    [refreshPending, workspaceId],
  );

  useEffect(() => {
    let active = true;
    void getAllowCellularVideoUploads().then(
      (value) => {
        if (active) {
          setAllowCellularUploads(value);
          setPreferenceReady(true);
        }
      },
      () => {
        if (active) setMessage("Could not check the cellular upload setting.");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refreshPending();
      void resumePendingUploads();
      const subscription = Network.addNetworkStateListener(
        (state) => void resumePendingUploads(state),
      );
      return () => {
        focusRevision.current++;
        subscription.remove();
        camera.current?.stopRecording();
        setCameraReady(false);
        setCameraOpen(false);
      };
    }, [refreshPending, resumePendingUploads]),
  );

  async function changeCellularUploadPolicy(value: boolean) {
    setAllowCellularUploads(value);
    try {
      await setAllowCellularVideoUploads(value);
      if (value) void resumePendingUploads();
    } catch (error) {
      setAllowCellularUploads(!value);
      setMessage(error instanceof Error ? error.message : "Could not save upload preference");
    }
  }

  function prepare(asset: VideoCaptureAsset, silent: boolean) {
    setSelectedAsset(asset);
    setTrimStart("0");
    setTrimEnd(String(Math.max(0, (asset.duration ?? 0) / 1000)));
    setRotation(0);
    setCrop("full");
    setMuted(silent);
    setGain("1");
    setCoverFrame("0");
    setMessage(null);
  }

  async function chooseVideo() {
    try {
      const result = await pickMedia({ source: "library", mediaTypes: ["videos"] });
      const asset = result.canceled ? undefined : result.assets[0];
      if (!asset) return;
      prepare(asset, false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not open this video");
      void errorHaptic();
    }
  }

  async function openCamera() {
    const revision = focusRevision.current;
    try {
      const cameraAccess = cameraPermission?.granted
        ? cameraPermission
        : await requestCameraPermission();
      if (revision !== focusRevision.current) return;
      if (!cameraAccess.granted) {
        setMessage("Camera access is required to record video.");
        return;
      }
      if (microphoneEnabled && !microphonePermission?.granted) {
        const microphoneAccess = await requestMicrophonePermission();
        if (revision !== focusRevision.current) return;
        if (!microphoneAccess.granted) setMicrophoneEnabled(false);
      }
      setCameraReady(false);
      setCameraOpen(true);
      setMessage(null);
    } catch {
      setMessage("Could not request camera access. Check your device settings.");
    }
  }

  async function startRecording() {
    if (!camera.current || !cameraReady || recording) return;
    recordingId.current++;
    recordingStartedAt.current = Date.now();
    pausedAt.current = 0;
    pausedDuration.current = 0;
    setRecording(true);
    setRecordingPaused(false);
    try {
      const result = await camera.current.recordAsync();
      if (!result) return;
      const endedAt = Date.now();
      const paused = pausedAt.current > 0 ? endedAt - pausedAt.current : 0;
      const durationMs = Math.max(
        1_000,
        endedAt - recordingStartedAt.current - pausedDuration.current - paused,
      );
      const size = videoDimensions(videoQuality);
      prepare(
        {
          uri: result.uri,
          fileName: `recording-${recordingStartedAt.current}.mp4`,
          mimeType: "video/mp4",
          duration: durationMs,
          width: size.width,
          height: size.height,
        },
        !microphoneEnabled,
      );
      setCameraOpen(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not record video");
      void errorHaptic();
    } finally {
      recordingId.current++;
      setRecording(false);
      setRecordingPaused(false);
    }
  }

  function stopRecording() {
    camera.current?.stopRecording();
  }

  async function toggleRecordingPause() {
    if (!camera.current || !recording || !pauseSupported) return;
    const now = Date.now();
    const id = recordingId.current;
    try {
      await camera.current.toggleRecordingAsync();
    } catch {
      if (id === recordingId.current) setMessage("Could not pause or resume recording.");
      return;
    }
    if (id !== recordingId.current) return;
    if (recordingPaused) {
      pausedDuration.current += now - pausedAt.current;
      pausedAt.current = 0;
    } else {
      pausedAt.current = now;
    }
    setRecordingPaused(!recordingPaused);
  }

  async function savePreparedVideo() {
    if (!selectedAsset) return;
    const start = decimal(trimStart);
    const end = decimal(trimEnd);
    const audioGain = decimal(gain);
    const cover = decimal(coverFrame);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      setMessage("Choose a trim end after the trim start.");
      return;
    }
    if (!Number.isFinite(audioGain) || audioGain < 0 || audioGain > 2) {
      setMessage("Volume must be between 0 and 2.");
      return;
    }
    if (!Number.isFinite(cover) || cover < start || cover > end) {
      setMessage("Cover frame must be inside the selected trim range.");
      return;
    }
    try {
      setOperation("save");
      const cropRecipe = cropForMode(selectedAsset, crop);
      await queueVideoCapture(workspaceId, selectedAsset, {
        source_range: { start_seconds: start, end_seconds: end },
        crop: cropRecipe,
        rotation,
        gain: audioGain,
        muted,
        cover_frame_seconds: cover,
      });
      setSelectedAsset(null);
      await refreshPending();
      setMessage("Saved on this device. Upload it now or keep working offline.");
      void successHaptic();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not save this video");
      void errorHaptic();
    } finally {
      setOperation(null);
    }
  }

  async function syncNow() {
    setOperation("upload");
    try {
      const count = await syncPendingVideoCaptures(workspaceId);
      setMessage(
        count > 0 ? `${count} capture${count === 1 ? "" : "s"} uploaded.` : "Everything is synced.",
      );
      void successHaptic();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Upload paused. Your capture is safe on this device.",
      );
      void errorHaptic();
    } finally {
      setOperation(null);
      await refreshPending();
    }
  }

  return (
    <Screen safeTop={false}>
      <Stack.Screen options={{ title: "Video projects" }} />
      <FormScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          gap: 24,
          paddingHorizontal: spacing.large,
          paddingTop: spacing.small,
          paddingBottom: spacing.extraLarge,
        }}
        refreshControl={
          <RefreshControl
            refreshing={pullRefresh.refreshing}
            onRefresh={() => {
              pullRefresh.onRefresh();
              void refreshPending();
            }}
          />
        }
      >
        <View style={{ gap: spacing.medium }}>
          {cameraOpen || selectedAsset ? null : (
            <View style={styles.actions}>
              <Button
                title="Record"
                accessibilityLabel="Record video"
                icon="video"
                intent="focal"
                style={captureAction}
                onPress={() => void run(openCamera)}
                disabled={busy}
              />
              <Button
                title="Import"
                accessibilityLabel="Import video"
                icon="gallery"
                style={captureAction}
                intent="ordinary"
                onPress={() => void run(chooseVideo)}
                disabled={busy}
              />
            </View>
          )}
          {cameraOpen ? (
            <View style={{ gap: spacing.medium }}>
              <View style={styles.cameraFrame}>
                <CameraView
                  ref={camera}
                  style={StyleSheet.absoluteFill}
                  mode="video"
                  facing={cameraFacing}
                  mute={!microphoneEnabled}
                  videoQuality={videoQuality}
                  onCameraReady={() => {
                    setCameraReady(true);
                    setPauseSupported(
                      camera.current?.getSupportedFeatures().toggleRecordingAsyncAvailable ?? false,
                    );
                  }}
                  onMountError={(event) => {
                    setCameraReady(false);
                    setMessage(event.message);
                  }}
                />
              </View>
              <View style={styles.actions}>
                <Button
                  title={cameraFacing === "back" ? "Use front camera" : "Use back camera"}
                  intent="ordinary"
                  onPress={() => {
                    setCameraReady(false);
                    setCameraFacing(cameraFacing === "back" ? "front" : "back");
                  }}
                  disabled={recording}
                />
                <Button
                  title={microphoneEnabled ? "Microphone on" : "Microphone off"}
                  intent="ordinary"
                  accessibilityRole="switch"
                  accessibilityState={{ checked: microphoneEnabled }}
                  onPress={() => setMicrophoneEnabled(!microphoneEnabled)}
                  disabled={recording || !microphonePermission?.granted}
                />
              </View>
              <OptionGroup<VideoQuality>
                label="Recording quality"
                disabled={recording}
                values={[
                  { value: "720p", label: "720p" },
                  { value: "1080p", label: "1080p" },
                  { value: "2160p", label: "4K" },
                ]}
                selected={videoQuality}
                onSelect={setVideoQuality}
              />
              <View style={styles.actions}>
                {recording ? (
                  <>
                    {pauseSupported ? (
                      <Button
                        disabled={pause.pending}
                        title={recordingPaused ? "Resume" : "Pause"}
                        intent="ordinary"
                        onPress={() => void pause.run(toggleRecordingPause)}
                      />
                    ) : null}
                    <Button
                      title="Stop recording"
                      intent="focal"
                      style={captureAction}
                      onPress={stopRecording}
                    />
                  </>
                ) : (
                  <>
                    <Button
                      title="Start recording"
                      intent="focal"
                      style={captureAction}
                      onPress={() => void run(startRecording)}
                      disabled={!cameraReady}
                    />
                    <Button title="Cancel" intent="quiet" onPress={() => setCameraOpen(false)} />
                  </>
                )}
              </View>
            </View>
          ) : null}
          {selectedAsset && !cameraOpen ? (
            <View style={{ gap: spacing.medium }}>
              <ContentTitle>{selectedAsset.fileName || "Selected video"}</ContentTitle>
              <View style={styles.actions}>
                <View style={styles.field}>
                  <BodyText>Trim start, seconds</BodyText>
                  <TextField
                    editable={!busy}
                    value={trimStart}
                    onChangeText={setTrimStart}
                    keyboardType="decimal-pad"
                    accessibilityLabel="Trim start in seconds"
                  />
                </View>
                <View style={styles.field}>
                  <BodyText>Trim end, seconds</BodyText>
                  <TextField
                    editable={!busy}
                    value={trimEnd}
                    onChangeText={setTrimEnd}
                    keyboardType="decimal-pad"
                    accessibilityLabel="Trim end in seconds"
                  />
                </View>
              </View>
              <OptionGroup
                label="Crop"
                disabled={busy}
                values={[
                  { value: "full", label: "Full frame" },
                  { value: "square", label: "Square" },
                  { value: "vertical", label: "Vertical" },
                ]}
                selected={crop}
                onSelect={setCrop}
              />
              <OptionGroup
                label="Rotation"
                disabled={busy}
                values={[
                  { value: "0", label: "0°" },
                  { value: "90", label: "90°" },
                  { value: "180", label: "180°" },
                  { value: "270", label: "270°" },
                ]}
                selected={`${rotation}`}
                onSelect={(value) => setRotation(Number(value) as typeof rotation)}
              />
              <View style={styles.actions}>
                <View style={styles.field}>
                  <BodyText>Volume, 0 to 2</BodyText>
                  <TextField
                    value={gain}
                    onChangeText={setGain}
                    keyboardType="decimal-pad"
                    editable={!muted && !busy}
                    accessibilityLabel="Audio volume"
                  />
                </View>
                <View style={styles.field}>
                  <BodyText>Cover frame, seconds</BodyText>
                  <TextField
                    editable={!busy}
                    value={coverFrame}
                    onChangeText={setCoverFrame}
                    keyboardType="decimal-pad"
                    accessibilityLabel="Cover frame in seconds"
                  />
                </View>
              </View>
              <RowGroup>
                <SwitchRow title="Mute audio" disabled={busy} value={muted} onChange={setMuted} />
              </RowGroup>
              <Button
                title="Save video"
                intent="focal"
                onPress={() => void run(savePreparedVideo)}
                disabled={busy}
                loading={operation === "save"}
              />
              <Button
                title="Cancel"
                intent="quiet"
                disabled={busy}
                onPress={() => setSelectedAsset(null)}
              />
            </View>
          ) : null}
        </View>
        {message ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[typography.bodyMedium, { color: colors.onSurfaceVariant }]}
          >
            {message}
          </Text>
        ) : null}
        {projects.data?.length === 0 ? (
          <EmptyState
            iconRole="videoProjects"
            title="No projects yet"
            body="Record or import a video to start one."
          />
        ) : projects.data ? (
          <RowGroup title="Recent projects" accessibilityRole="list">
            {projects.data.map((project) => (
              <ProjectRow key={project.id} project={project} />
            ))}
          </RowGroup>
        ) : null}
        <DelayedQueryPlaceholder
          pending={projects.isPending}
          offline={projects.fetchStatus === "paused"}
        />
        {projects.isError ? (
          <QueryNotice
            message="Could not load recent projects."
            retry={() => void projects.refetch()}
          />
        ) : null}
        <RowGroup title="Uploads">
          {pending > 0 ? (
            <PressableRow
              disabled={busy}
              leading={<IconTile icon="upload" tone="violet" />}
              title={`Upload ${countLabel(pending, "video")}`}
              detail="Saved on this device"
              trailing={
                operation === "upload" ? <ActivityIndicator color={colors.primary} /> : undefined
              }
              chevron
              onPress={() => void run(syncNow)}
            />
          ) : null}
          <SwitchRow
            title="Use mobile data"
            accessibilityLabel="Upload large videos over mobile data"
            disabled={preference.pending || !preferenceReady}
            value={allowCellularUploads}
            onChange={(value) => void preference.run(() => changeCellularUploadPolicy(value))}
          />
        </RowGroup>
      </FormScrollView>
    </Screen>
  );
}

function ProjectRow({ project }: { project: VideoProjectSummary }) {
  const { colors, spacing, typography } = useNativeTheme().manifest;
  const attention = project.sync_status === "needs_attention";
  return (
    <View
      accessible
      style={{
        alignItems: "center",
        flexDirection: "row",
        gap: spacing.medium,
        paddingHorizontal: spacing.medium,
        paddingVertical: 11,
      }}
    >
      <IconTile icon="videoProjects" tone={attention ? "danger" : "violet"} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={2} style={[typography.bodyLarge, { color: colors.onSurface }]}>
          {project.name}
        </Text>
        <BodyText>
          {attention
            ? project.attention_reason || "Needs attention"
            : sentenceCase(project.sync_status)}
        </BodyText>
      </View>
    </View>
  );
}

/** One choice from a few, held still while the camera or a save is using it. */
function OptionGroup<T extends string>({
  disabled,
  label,
  onSelect,
  selected,
  values,
}: {
  disabled: boolean;
  label: string;
  onSelect: (value: T) => void;
  selected: NoInfer<T>;
  values: readonly { value: T; label: string }[];
}) {
  return (
    <View
      accessibilityElementsHidden={disabled}
      importantForAccessibility={disabled ? "no-hide-descendants" : "auto"}
      pointerEvents={disabled ? "none" : "auto"}
      style={{ gap: 6, opacity: disabled ? 0.5 : 1 }}
    >
      <BodyText>{label}</BodyText>
      <Segments values={values} selected={selected} onSelect={onSelect} />
    </View>
  );
}

function decimal(input: string) {
  return input.trim() ? Number(input.replace(",", ".")) : Number.NaN;
}

function cropForMode(asset: ImagePicker.ImagePickerAsset, mode: "full" | "square" | "vertical") {
  if (mode === "full" || asset.width <= 0 || asset.height <= 0) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  const sourceRatio = asset.width / asset.height;
  const targetRatio = mode === "square" ? 1 : 9 / 16;
  if (sourceRatio > targetRatio) {
    const width = targetRatio / sourceRatio;
    return { x: (1 - width) / 2, y: 0, width, height: 1 };
  }
  const height = sourceRatio / targetRatio;
  return { x: 0, y: (1 - height) / 2, width: 1, height };
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  cameraFrame: { aspectRatio: 16 / 9, overflow: "hidden", borderRadius: 12 },
  field: { flex: 1, minWidth: 140, gap: 6 },
});

function videoDimensions(quality: VideoQuality): {
  width: number;
  height: number;
} {
  switch (quality) {
    case "2160p":
      return { width: 3840, height: 2160 };
    case "720p":
      return { width: 1280, height: 720 };
    case "480p":
      return { width: 854, height: 480 };
    case "4:3":
      return { width: 640, height: 480 };
    default:
      return { width: 1920, height: 1080 };
  }
}
