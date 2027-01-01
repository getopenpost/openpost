import * as FileSystem from "expo-file-system/legacy";
import * as Network from "expo-network";
import { File } from "expo-file-system";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  createCapturedVideoProjectDocument,
  type ProjectAssetPreparation,
} from "@openpost/video-project";
import { videoProjectQueryKeys } from "@openpost/query-catalog";
import {
  captureWorkspaceQueryScope,
  requireCurrentQueryActor,
  type WorkspaceQueryScope,
} from "./query-session";
import { api, errorMessage } from "./api/client";
import { uploadSessionFile } from "./media";
import { queryClient } from "./query-client";
import { videoProjectUploadAvailability } from "./video-project-upload-policy";
import { getAllowCellularVideoUploads } from "./video-project-upload-preferences";

const CAPTURE_QUEUE_DIRECTORY = `${FileSystem.documentDirectory ?? ""}video-project-captures`;
const CAPTURE_QUEUE_FILE = `${CAPTURE_QUEUE_DIRECTORY}/queue.json`;

export type VideoCaptureAsset = {
  uri: string;
  fileName?: string | null;
  mimeType?: string;
  fileSize?: number;
  duration?: number | null;
  width: number;
  height: number;
};

type PendingCapture = {
  id: string;
  workspaceId: string;
  name: string;
  uri: string;
  filename: string;
  mimeType: string;
  size: number;
  sha256: string;
  durationSeconds: number;
  width: number;
  height: number;
  preparation: ProjectAssetPreparation;
  queuedAt: number;
};

// Saves, upload completions and sign-out share one file across all Workspaces.
// Keep network waits outside the file transaction so offline saves can proceed.
let queueTail = Promise.resolve();
function withQueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = queueTail.then(operation);
  queueTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

async function readQueue(): Promise<PendingCapture[]> {
  const info = await FileSystem.getInfoAsync(CAPTURE_QUEUE_FILE);
  if (!info.exists) return [];

  try {
    const decoded: unknown = JSON.parse(await FileSystem.readAsStringAsync(CAPTURE_QUEUE_FILE));
    if (!Array.isArray(decoded) || !decoded.every(isPendingCapture)) {
      throw new Error("The saved capture queue has an invalid format");
    }
    return decoded;
  } catch (cause) {
    throw new Error("Saved capture queue could not be read. Captures remain on this device.", {
      cause,
    });
  }
}

async function writeQueue(queue: PendingCapture[]): Promise<void> {
  await FileSystem.makeDirectoryAsync(CAPTURE_QUEUE_DIRECTORY, { intermediates: true });
  await FileSystem.writeAsStringAsync(CAPTURE_QUEUE_FILE, JSON.stringify(queue));
}

export async function queueVideoCapture(
  workspaceId: string,
  asset: VideoCaptureAsset,
  preparation: ProjectAssetPreparation,
): Promise<void> {
  const scope = captureWorkspaceQueryScope(workspaceId);
  return withQueue(async () => {
    requireCurrentQueryActor(scope);
    const queue = await readQueue();
    const id = `capture-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    await FileSystem.makeDirectoryAsync(CAPTURE_QUEUE_DIRECTORY, { intermediates: true });
    const extension = asset.fileName?.split(".").pop() || "mp4";
    const uri = `${CAPTURE_QUEUE_DIRECTORY}/${id}.${extension}`;
    await FileSystem.copyAsync({ from: asset.uri, to: uri });
    const info = await FileSystem.getInfoAsync(uri);
    if (!info.exists || typeof info.size !== "number" || info.size <= 0) {
      throw new Error("The captured video could not be read");
    }
    const contentHash = await fileSHA256(uri);
    await writeQueue([
      ...queue,
      {
        id,
        workspaceId,
        name: asset.fileName?.replace(/\.[^.]+$/, "") || "Mobile capture",
        uri,
        filename: asset.fileName || `${id}.${extension}`,
        mimeType: asset.mimeType || "video/mp4",
        size: info.size,
        sha256: contentHash,
        durationSeconds: Math.max(0, (asset.duration ?? 0) / 1000),
        width: asset.width,
        height: asset.height,
        preparation,
        queuedAt: Date.now(),
      },
    ]);
  });
}

export async function pendingVideoCaptureCount(workspaceId: string): Promise<number> {
  return (await withQueue(readQueue)).filter((entry) => entry.workspaceId === workspaceId).length;
}

export async function purgeVideoProjectDeviceData(): Promise<void> {
  await withQueue(() => FileSystem.deleteAsync(CAPTURE_QUEUE_DIRECTORY, { idempotent: true }));
}

class VideoProjectUploadDeferredError extends Error {
  constructor(readonly reason: "offline" | "wifi_required") {
    super(
      reason === "wifi_required"
        ? "Upload is waiting for Wi-Fi. Enable cellular uploads to continue now."
        : "Upload is waiting for a connection.",
    );
    this.name = "VideoProjectUploadDeferredError";
  }
}

const uploads = new Map<string, Promise<number>>();

export function syncPendingVideoCaptures(
  workspaceId: string,
  networkState?: Network.NetworkState,
): Promise<number> {
  const scope = captureWorkspaceQueryScope(workspaceId);
  const key = `${scope.actorRevision}:${workspaceId}`;
  const pending = uploads.get(key);
  if (pending) return pending;
  const upload = uploadPending(scope, networkState).finally(() => uploads.delete(key));
  uploads.set(key, upload);
  return upload;
}

async function uploadPending(
  scope: WorkspaceQueryScope,
  networkState?: Network.NetworkState,
): Promise<number> {
  const { workspaceId } = scope;
  const network = networkState ?? (await Network.getNetworkStateAsync());
  const availability = videoProjectUploadAvailability(
    network,
    await getAllowCellularVideoUploads(),
  );
  if (availability !== "allowed") throw new VideoProjectUploadDeferredError(availability);
  const queue = await withQueue(readQueue);
  let synced = 0;
  for (const capture of queue) {
    if (capture.workspaceId !== workspaceId) continue;
    requireCurrentQueryActor(scope);
    await uploadCapture(capture);
    await withQueue(async () => {
      requireCurrentQueryActor(scope);
      const current = await readQueue();
      await writeQueue(current.filter((entry) => entry.id !== capture.id));
      await FileSystem.deleteAsync(capture.uri, { idempotent: true });
    });
    synced += 1;
  }
  if (synced > 0) {
    await queryClient.invalidateQueries({
      queryKey: videoProjectQueryKeys.lists(workspaceId),
      refetchType: "active",
    });
  }
  return synced;
}

async function uploadCapture(capture: PendingCapture): Promise<void> {
  const client = api();
  const contentHash = capture.sha256 || (await fileSHA256(capture.uri));
  const created = await client.POST("/video-projects", {
    body: {
      id: capture.id,
      workspace_id: capture.workspaceId,
      name: capture.name,
      device_id: "mobile",
      document: createCapturedVideoProjectDocument({
        id: capture.id,
        name: capture.name,
        fileName: capture.filename,
        durationSeconds: capture.durationSeconds,
        width: capture.width,
        height: capture.height,
        preparation: capture.preparation,
        createdAt: capture.queuedAt,
      }),
    },
  });
  if (created.error || !created.data) {
    throw new Error(
      errorMessage(created.response, "Could not create Video Project", created.error),
    );
  }
  const reserved = await client.POST("/video-projects/{id}/assets", {
    params: { path: { id: created.data.id } },
    body: {
      workspace_id: capture.workspaceId,
      stable_media_id: capture.id,
      original_filename: capture.filename,
      mime_type: capture.mimeType,
      size: capture.size,
      sha256: contentHash,
      device_id: "mobile",
      preparation: { ...capture.preparation },
    },
  });
  if (reserved.error || !reserved.data) {
    throw new Error(
      errorMessage(reserved.response, "Could not prepare Project Asset", reserved.error),
    );
  }
  const begin = await client.POST("/video-projects/{id}/assets/{asset_id}/begin-upload", {
    params: { path: { id: created.data.id, asset_id: reserved.data.id } },
    body: { workspace_id: capture.workspaceId },
  });
  if (begin.error || !begin.data) {
    throw new Error(
      errorMessage(begin.response, "Could not begin Project Asset upload", begin.error),
    );
  }
  const session = await client.POST("/media/upload-session", {
    body: {
      workspace_id: capture.workspaceId,
      filename: capture.filename,
      mime_type: capture.mimeType,
      size: capture.size,
      source: "camera",
      asset_kind: "project_asset",
      accept_multipart: true,
      project_asset_id: reserved.data.id,
      client_sha256: contentHash,
    },
  });
  if (session.error || !session.data) {
    throw new Error(
      errorMessage(session.response, "Could not start Project Asset upload", session.error),
    );
  }
  await uploadSessionFile(
    client,
    capture.workspaceId,
    session.data,
    capture.uri,
    capture.size,
    "Project Asset upload failed",
  );
  const complete = await client.POST("/media/upload-session/{id}/complete", {
    params: { path: { id: session.data.media_id } },
    body: { workspace_id: capture.workspaceId },
  });
  if (complete.error) {
    throw new Error(
      errorMessage(complete.response, "Could not finish Project Asset upload", complete.error),
    );
  }
}

async function fileSHA256(uri: string): Promise<string> {
  const hasher = sha256.create();
  const reader = new File(uri).readableStream().getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return bytesToHex(hasher.digest());
      hasher.update(value);
    }
  } finally {
    reader.releaseLock();
  }
}

function isPendingCapture(value: unknown): value is PendingCapture {
  if (!value || typeof value !== "object") return false;
  const capture = value as Partial<PendingCapture>;
  return (
    typeof capture.id === "string" &&
    typeof capture.workspaceId === "string" &&
    typeof capture.name === "string" &&
    typeof capture.uri === "string" &&
    typeof capture.filename === "string" &&
    typeof capture.mimeType === "string" &&
    typeof capture.size === "number" &&
    Number.isFinite(capture.size) &&
    typeof capture.durationSeconds === "number" &&
    Number.isFinite(capture.durationSeconds) &&
    typeof capture.width === "number" &&
    Number.isFinite(capture.width) &&
    typeof capture.height === "number" &&
    Number.isFinite(capture.height) &&
    typeof capture.queuedAt === "number" &&
    Number.isFinite(capture.queuedAt) &&
    Boolean(capture.preparation && typeof capture.preparation === "object")
  );
}
