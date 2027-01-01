export type VideoProjectSyncStatus =
  | "pending"
  | "uploading"
  | "saving"
  | "synced"
  | "needs_attention";

export type ProjectAssetStatus = "pending" | "uploading" | "ready" | "needs_storage" | "failed";

export interface PortableVideoProjectDocument {
  id: string;
  schemaVersion?: number;
  name?: string;
  timeline: Record<string, unknown>;
  [key: string]: unknown;
}

export interface PortableQuickCutProjectDocument<TSource = unknown, TSegment = unknown> {
  id: string;
  name: string;
  schemaFamily: "quick-cut";
  schemaVersion: 1;
  timeline: {
    sources: TSource[];
    segments: TSegment[];
    markers?: Array<{ id: string; sourceId: string; time: number; name: string }>;
  };
  settings: {
    cutMode: "nearestKeyframe" | "exact";
    merge: boolean;
    removeMarkedRanges: boolean;
  };
  createdAt: number;
  updatedAt: number;
}

export interface VideoProjectMutationOperation {
  kind: "set" | "delete";
  target: string;
  path: `/${string}`;
  value?: unknown;
}

export interface VideoProjectMutationBatch {
  workspace_id: string;
  mutation_id: string;
  base_revision: number;
  device_id?: string;
  operations: VideoProjectMutationOperation[];
}

export interface ProjectAssetPreparation {
  source_range?: { start_seconds: number; end_seconds: number };
  crop?: { x: number; y: number; width: number; height: number };
  rotation?: 0 | 90 | 180 | 270;
  gain?: number;
  muted?: boolean;
  cover_frame_seconds?: number;
}

export interface CapturedVideoProjectInput {
  id: string;
  name: string;
  fileName: string;
  durationSeconds: number;
  width: number;
  height: number;
  preparation: ProjectAssetPreparation;
  createdAt?: number;
}

export interface CapturedPointerTrack {
  id: string;
  samples: Array<{ time: number; x: number; y: number; glyph?: "arrow" | "hand" | "text" }>;
  buttons: Array<{
    time: number;
    x: number;
    y: number;
    down: boolean;
    button: number;
    glyph?: "arrow" | "hand" | "text";
  }>;
}

export interface CapturedVideoProjectAssetInput {
  id: string;
  kind: "screen" | "camera" | "microphone";
  fileName: string;
  durationSeconds: number;
  startOffsetSeconds: number;
  width: number;
  height: number;
  preparation: ProjectAssetPreparation;
  pointerTrack?: CapturedPointerTrack;
}

export interface CapturedVideoProjectAssetsInput {
  id: string;
  name: string;
  assets: CapturedVideoProjectAssetInput[];
  createdAt?: number;
}

const CAPTURE_PROJECT_FPS = 30;
const CAPTURE_PROJECT_SCHEMA_VERSION = 6;

const CROP_STEPS = 1_000_000;

/** What to cut before and after the kept part, always leaving at least one step of picture. */
function cropEdges(start: number, size: number): [before: number, after: number] {
  const steps = (value: number, most: number) =>
    Math.max(0, Math.min(most, Math.round(value * CROP_STEPS)));
  const before = steps(start, CROP_STEPS - 1);
  const after = steps(1 - start - size, CROP_STEPS - 1 - before);
  return [before / CROP_STEPS, after / CROP_STEPS];
}

function positive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function captureFrames(seconds: number | undefined, fallback: number): number {
  const frames = Math.round((seconds ?? NaN) * CAPTURE_PROJECT_FPS);
  return Number.isSafeInteger(frames) ? Math.max(0, frames) : fallback;
}

function captureTiming(input: Pick<CapturedVideoProjectInput, "durationSeconds" | "preparation">) {
  const range = input.preparation.source_range;
  const fallback = Math.max(CAPTURE_PROJECT_FPS, captureFrames(range?.end_seconds, 0));
  const sourceDuration =
    input.durationSeconds > 0
      ? Math.max(1, captureFrames(input.durationSeconds, fallback))
      : fallback;
  const sourceStart = Math.min(sourceDuration - 1, captureFrames(range?.start_seconds, 0));
  const sourceEnd = Math.max(
    sourceStart + 1,
    Math.min(sourceDuration, captureFrames(range?.end_seconds, sourceDuration)),
  );
  return { sourceDuration, sourceStart, sourceEnd };
}

function captureCrop({ crop }: ProjectAssetPreparation) {
  const x = crop && crop.x > 0 && crop.x < 1 ? crop.x : 0;
  const y = crop && crop.y > 0 && crop.y < 1 ? crop.y : 0;
  const width = Math.min(1 - x, positive(crop?.width, 1));
  const height = Math.min(1 - y, positive(crop?.height, 1));
  const [left, right] = cropEdges(x, width);
  const [top, bottom] = cropEdges(y, height);
  return { width, height, edges: { top, right, bottom, left } };
}

function captureVolume({ muted, gain }: ProjectAssetPreparation) {
  return muted ? 0 : gain !== undefined && Number.isFinite(gain) ? Math.max(0, gain) : 1;
}

export function createCapturedVideoProjectDocument(input: CapturedVideoProjectInput) {
  const createdAt = input.createdAt ?? Date.now();
  const sourceWidth = positive(input.width, 1920);
  const sourceHeight = positive(input.height, 1080);
  const { sourceDuration, sourceStart, sourceEnd } = captureTiming(input);
  const crop = captureCrop(input.preparation);
  const croppedWidth = Math.max(1, Math.round(sourceWidth * crop.width));
  const croppedHeight = Math.max(1, Math.round(sourceHeight * crop.height));
  const quarterTurn = input.preparation.rotation === 90 || input.preparation.rotation === 270;
  const canvasWidth = quarterTurn ? croppedHeight : croppedWidth;
  const canvasHeight = quarterTurn ? croppedWidth : croppedHeight;

  return {
    id: input.id,
    name: input.name,
    description: "",
    createdAt,
    updatedAt: createdAt,
    duration: (sourceEnd - sourceStart) / CAPTURE_PROJECT_FPS,
    schemaVersion: CAPTURE_PROJECT_SCHEMA_VERSION,
    schemaFamily: "openpost" as const,
    thumbnailId: input.id,
    metadata: {
      width: canvasWidth,
      height: canvasHeight,
      fps: CAPTURE_PROJECT_FPS,
      backgroundColor: "#000000",
    },
    timeline: {
      tracks: [
        {
          id: "track-video-main",
          name: "Video",
          kind: "video" as const,
          height: 96,
          locked: false,
          syncLock: true,
          visible: true,
          muted: false,
          solo: false,
          volume: 1,
          order: 0,
        },
        {
          id: "track-audio",
          name: "Audio",
          kind: "audio" as const,
          height: 72,
          locked: false,
          syncLock: true,
          visible: true,
          muted: false,
          solo: false,
          volume: 1,
          order: 1,
        },
      ],
      items: [
        {
          id: `clip-${input.id}`,
          trackId: "track-video-main",
          from: 0,
          durationInFrames: sourceEnd - sourceStart,
          label: input.fileName,
          type: "video" as const,
          mediaId: input.id,
          sourceStart,
          sourceEnd,
          sourceDuration,
          sourceFps: CAPTURE_PROJECT_FPS,
          sourceWidth,
          sourceHeight,
          transform: {
            x: 0,
            y: 0,
            width: croppedWidth,
            height: croppedHeight,
            rotation: input.preparation.rotation ?? 0,
          },
          crop: crop.edges,
          volume: captureVolume(input.preparation),
        },
      ],
      transitions: [],
    },
    animationPresets: [],
  };
}

export function createCapturedVideoProjectDocumentFromAssets(
  input: CapturedVideoProjectAssetsInput,
) {
  const createdAt = input.createdAt ?? Date.now();
  const visual = input.assets.find((asset) => asset.kind !== "microphone");
  const canvasWidth = positive(visual?.width, 1920);
  const canvasHeight = positive(visual?.height, 1080);
  const linkedGroupId = input.assets.length > 1 ? `recording-${input.id}` : undefined;
  const timing = input.assets.map((asset) => ({
    ...captureTiming(asset),
    from: captureFrames(asset.startOffsetSeconds, 0),
  }));
  const duration =
    timing.reduce(
      (maximum, { from, sourceStart, sourceEnd }) =>
        Math.max(maximum, from + sourceEnd - sourceStart),
      0,
    ) / CAPTURE_PROJECT_FPS;

  const pointerTracks = input.assets
    .filter((asset) => asset.kind === "screen" && asset.pointerTrack)
    .map((asset) => asset.pointerTrack!);

  return {
    id: input.id,
    name: input.name,
    description: "",
    createdAt,
    updatedAt: createdAt,
    duration,
    schemaVersion: CAPTURE_PROJECT_SCHEMA_VERSION,
    schemaFamily: "openpost" as const,
    thumbnailId: visual?.id ?? input.assets[0]?.id ?? "",
    metadata: {
      width: canvasWidth,
      height: canvasHeight,
      fps: CAPTURE_PROJECT_FPS,
      backgroundColor: "#000000",
    },
    timeline: {
      tracks: input.assets.map((asset, index) => {
        const kind = asset.kind === "microphone" ? ("audio" as const) : ("video" as const);
        return {
          id: `track-${asset.kind}-${asset.id}`,
          name: `${asset.kind === "microphone" ? "Mic" : asset.kind === "camera" ? "Camera" : "Screen"} ${index + 1}`,
          kind,
          height: kind === "video" ? 96 : 72,
          locked: false,
          syncLock: true,
          visible: true,
          muted: false,
          solo: false,
          volume: 1,
          order: index,
        };
      }),
      items: input.assets.map((asset, index) => {
        const { from, sourceDuration, sourceStart, sourceEnd } = timing[index]!;
        const audio = asset.kind === "microphone";
        const base = {
          id: `clip-${asset.id}`,
          trackId: `track-${asset.kind}-${asset.id}`,
          from,
          durationInFrames: sourceEnd - sourceStart,
          label: asset.fileName,
          type: audio ? ("audio" as const) : ("video" as const),
          mediaId: asset.id,
          linkedGroupId,
          sourceStart,
          sourceEnd,
          sourceDuration,
          sourceFps: CAPTURE_PROJECT_FPS,
          volume: captureVolume(asset.preparation),
        };
        if (audio) return base;
        const crop = captureCrop(asset.preparation);
        const sourceWidth = positive(asset.width, canvasWidth);
        const sourceHeight = positive(asset.height, canvasHeight);
        const croppedWidth = Math.max(1, Math.round(sourceWidth * crop.width));
        const croppedHeight = Math.max(1, Math.round(sourceHeight * crop.height));
        const demo =
          asset.kind === "screen" && asset.pointerTrack
            ? {
                role: "screen" as const,
                cursor: {
                  mode: "hidden" as const,
                  size: 1.5,
                  smoothing: "smooth" as const,
                  halo: false,
                  clickRing: false,
                  color: "#ffffff",
                  trackId: asset.pointerTrack.id,
                },
              }
            : undefined;
        return {
          ...base,
          ...(demo ? { demo } : undefined),
          transform: {
            x: 0,
            y: 0,
            width: croppedWidth,
            height: croppedHeight,
            rotation: asset.preparation.rotation ?? 0,
          },
          crop: crop.edges,
        };
      }),
      transitions: [],
      ...(pointerTracks.length > 0 ? { pointerTracks } : undefined),
    },
    animationPresets: [],
  };
}

export interface PendingVideoProjectMutation {
  projectId: string;
  batch: VideoProjectMutationBatch;
  queuedAt: number;
  attempts: number;
}

export interface MutationOutboxStorage {
  load(): Promise<PendingVideoProjectMutation[]>;
  save(entries: PendingVideoProjectMutation[]): Promise<void>;
}

export type MutationDeliveryResult =
  | { outcome: "refused" }
  | { outcome: "applied"; revision: number }
  | { outcome: "conflict"; revision: number; conflictId: string };

const DEVICE_ONLY_KEYS = new Set([
  "rootFolderHandle",
  "rootFolderName",
  "currentFrame",
  "zoomLevel",
  "scrollPosition",
  "selection",
  "selections",
  "panelLayout",
]);

export function portableVideoProjectDocument<T extends object>(document: T): T {
  // SAFETY: stripDeviceState preserves the input object's shape while removing device-only keys recursively.
  return stripDeviceState(document) as T;
}

const STABLE_TIMELINE_COLLECTIONS = new Set([
  "tracks",
  "items",
  "transitions",
  "compositions",
  "sources",
  "segments",
]);

/**
 * Build mutations at the smallest stable authored entity/property boundary.
 * Collection membership and ordering remain one operation because those edits
 * affect a shared timeline region. Property edits on existing IDs can rebase
 * independently across devices.
 */
export function videoProjectMutationOperations(
  previousDocument: object,
  nextDocument: object,
): VideoProjectMutationOperation[] {
  const previous = portableVideoProjectDocument(previousDocument);
  const next = portableVideoProjectDocument(nextDocument);
  const operations: VideoProjectMutationOperation[] = [];
  for (const [key, before, after] of pairedValues(previous, next)) {
    if (key === "timeline" && isRecord(before) && isRecord(after)) {
      diffTimeline(before, after, operations);
      continue;
    }
    appendValueMutation(operations, before, after, `project:${key}`, `/${pointer(key)}`);
  }
  return operations;
}

function diffTimeline(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  operations: VideoProjectMutationOperation[],
): void {
  for (const [key, before, after] of pairedValues(previous, next)) {
    if (STABLE_TIMELINE_COLLECTIONS.has(key) && Array.isArray(before) && Array.isArray(after)) {
      diffStableCollection(before, after, key, operations);
      continue;
    }
    appendValueMutation(operations, before, after, `timeline:${key}`, `/timeline/${pointer(key)}`);
  }
}

function diffStableCollection(
  previous: unknown[],
  next: unknown[],
  collection: string,
  operations: VideoProjectMutationOperation[],
): void {
  const previousRecords = previous.every(hasStableId) ? previous : null;
  const nextRecords = next.every(hasStableId) ? next : null;
  const stableOrder =
    previousRecords !== null &&
    nextRecords !== null &&
    previous.length === next.length &&
    previousRecords.every((entry, index) => entry.id === nextRecords[index]?.id);
  if (!stableOrder || !previousRecords || !nextRecords) {
    appendValueMutation(
      operations,
      previous,
      next,
      `timeline:${collection}`,
      `/timeline/${pointer(collection)}`,
    );
    return;
  }

  const singular = collection.endsWith("s") ? collection.slice(0, -1) : collection;
  for (let index = 0; index < nextRecords.length; index += 1) {
    const before = previousRecords[index];
    const after = nextRecords[index];
    if (!before || !after) continue;
    diffRecord(
      before,
      after,
      `${singular}:${after.id}`,
      `/timeline/${pointer(collection)}/${index}`,
      operations,
    );
  }
}

function diffRecord(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
  target: string,
  path: string,
  operations: VideoProjectMutationOperation[],
): void {
  for (const [key, before, after] of pairedValues(previous, next)) {
    if (isRecord(before) && isRecord(after)) {
      diffRecord(before, after, `${target}.${key}`, `${path}/${pointer(key)}`, operations);
      continue;
    }
    appendValueMutation(operations, before, after, `${target}.${key}`, `${path}/${pointer(key)}`);
  }
}

function appendValueMutation(
  operations: VideoProjectMutationOperation[],
  previous: unknown,
  next: unknown,
  target: string,
  path: string,
): void {
  if (sameJsonValue(previous, next)) return;
  if (next === undefined) {
    operations.push({ kind: "delete", target, path: path as `/${string}` });
    return;
  }
  operations.push({
    kind: "set",
    target,
    path: path as `/${string}`,
    value: next,
  });
}

function hasStableId(value: unknown): value is Record<string, unknown> & { id: string } {
  return isRecord(value) && typeof value.id === "string" && value.id.length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** An authored key can share its name with an inherited one, such as "toString". */
function ownValue(record: object, key: string): unknown {
  return Object.hasOwn(record, key) ? Reflect.get(record, key) : undefined;
}

/** Each key of either record with both its values, in one order. */
function pairedValues(previous: object, next: object) {
  return [...new Set([...Object.keys(previous), ...Object.keys(next)])]
    .sort()
    .map((key) => [key, ownValue(previous, key), ownValue(next, key)] as const);
}

/** Equal once stored: the server returns object keys in its own order. */
function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((entry, index) => sameJsonValue(entry, right[index]))
    );
  }
  if (isRecord(left) && isRecord(right)) {
    return pairedValues(left, right).every(([, before, after]) => sameJsonValue(before, after));
  }
  return JSON.stringify(left) === JSON.stringify(right);
}

function pointer(segment: string): string {
  return segment.replaceAll("~", "~0").replaceAll("/", "~1");
}

function stripDeviceState(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripDeviceState);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !DEVICE_ONLY_KEYS.has(key))
      .map(([key, child]) => [key, stripDeviceState(child)]),
  );
}

export class VideoProjectMutationOutbox {
  private draining: Promise<MutationDeliveryResult[]> | null = null;

  constructor(private readonly storage: MutationOutboxStorage) {}

  // Serialize storage transactions, never the network call between them.
  private pendingStorage: Promise<void> = Promise.resolve();

  private withStorage<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pendingStorage.then(operation);
    this.pendingStorage = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  enqueue(entry: PendingVideoProjectMutation): Promise<void> {
    return this.withStorage(async () => {
      const current = await this.storage.load();
      if (current.some((candidate) => sameMutation(candidate, entry))) return;
      await this.storage.save([...current, entry]);
    });
  }

  drain(
    deliver: (entry: PendingVideoProjectMutation) => Promise<MutationDeliveryResult>,
  ): Promise<MutationDeliveryResult[]> {
    if (!this.draining) {
      this.draining = this.drainOnce(deliver).finally(() => {
        this.draining = null;
      });
    }
    return this.draining;
  }

  private async drainOnce(
    deliver: (entry: PendingVideoProjectMutation) => Promise<MutationDeliveryResult>,
  ): Promise<MutationDeliveryResult[]> {
    const results: MutationDeliveryResult[] = [];
    while (true) {
      const [next] = await this.withStorage(() => this.storage.load());
      if (!next) return results;
      let result: MutationDeliveryResult;
      try {
        result = await deliver(next);
      } catch (error) {
        await this.settle(next);
        // Keep this retry queued, but report any edit already removed as unsavable.
        if (results.some((result) => result.outcome === "refused")) return results;
        throw error;
      }
      await this.settle(next, result);
      results.push(result);
    }
  }

  private settle(
    next: PendingVideoProjectMutation,
    result?: MutationDeliveryResult,
  ): Promise<void> {
    return this.withStorage(async () => {
      const [first, ...rest] = await this.storage.load();
      if (!first || !sameMutation(first, next)) return;
      if (!result) {
        await this.storage.save([{ ...first, attempts: first.attempts + 1 }, ...rest]);
        return;
      }
      if (result.outcome === "applied") {
        for (const [index, entry] of rest.entries()) {
          if (sameProject(entry, next))
            rest[index] = { ...entry, batch: { ...entry.batch, base_revision: result.revision } };
        }
      }
      await this.storage.save(rest);
    });
  }
}

function sameProject(left: PendingVideoProjectMutation, right: PendingVideoProjectMutation) {
  return left.projectId === right.projectId && left.batch.workspace_id === right.batch.workspace_id;
}

function sameMutation(left: PendingVideoProjectMutation, right: PendingVideoProjectMutation) {
  return sameProject(left, right) && left.batch.mutation_id === right.batch.mutation_id;
}
