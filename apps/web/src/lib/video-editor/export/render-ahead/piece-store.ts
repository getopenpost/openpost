/* oxlint-disable anti-slop/no-runtime-typeof -- Binary OPFS piece deserialization validates untrusted persisted JSON headers and byte buffers at the storage boundary. */
/**
 * OPFS-backed piece store for render-ahead video segments and encoded audio mixes.
 *
 * Layout under browser OPFS (`navigator.storage.getDirectory()`), never inside user project folders:
 *   openpost-render-ahead-v1/
 *     manifest.json
 *     <safeScope>/<safeProjectId>/
 *       v-<hash>.seg
 *       a-<hash>.aud
 *
 * Every stored piece stores timestamps relative to its own start (0 s), carries a CRC32 over
 * header + payload, and validates decoder configuration compatibility on read. Corrupt or
 * mismatched entries are deleted and reported as misses so export renders them fresh.
 */
import type { EncodedAudioPart } from '../../media/export-audio';
import type { EncodedVideoSegment } from '../../media/render-segments';
import {
	LOCAL_RENDER_AHEAD_SCOPE,
	RENDER_AHEAD_APP_VERSION,
	RENDER_AHEAD_MAX_BYTES,
	RENDER_AHEAD_MAX_PENDING_WRITE_BYTES,
	RENDER_AHEAD_OPFS_ROOT,
	RENDER_AHEAD_QUOTA_SHARE,
	RENDER_AHEAD_VERSION,
	renderAheadScopeForWorkspace
} from './version';

function decoderConfigKey(
	config: { codec: string; description?: AllowSharedBufferSource } | null
): string {
	if (!config) return '';
	const description = config.description;
	let bytes = '';
	if (description) {
		const view = ArrayBuffer.isView(description)
			? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
			: new Uint8Array(description);
		for (const byte of view) bytes += byte.toString(16).padStart(2, '0');
	}
	return `${config.codec}|${bytes}`;
}

const VIDEO_MAGIC = 0x52415653; // 'RAVS'
const AUDIO_MAGIC = 0x52414155; // 'RAAU'
const FORMAT_VERSION = 2;
const HEADER_PREFIX_BYTES = 16; // magic(4) + formatVersion(4) + headerLen(4) + crc32(4)
const MANIFEST_FILE = 'manifest.json';
const STORE_LOCK_NAME = 'openpost-render-ahead-manifest-v1';
const MAX_TRACKED_RUNS = 16;

export interface StoredVideoSegmentHeader {
	rendererVersion: number;
	appVersion: string;
	kind: 'encode' | 'splice';
	/** True when packets are pre-StreamJoiner raw encoder output. */
	raw: boolean;
	frameCount: number;
	encodedFrames: number;
	fps: number;
	/** Segment index used when already joined (splice segments). */
	joinedIndex?: number;
	encoderConfigKey: string;
	decoderConfig: {
		codec: string;
		codedWidth?: number;
		codedHeight?: number;
		displayAspectWidth?: number;
		displayAspectHeight?: number;
		colorSpace?: VideoColorSpaceInit;
		hardwareAcceleration?: HardwareAcceleration;
		optimizeForLatency?: boolean;
		descriptionBase64?: string;
	};
	packets: Array<{
		type: 'key' | 'delta';
		/** Timestamp relative to segment start (`packet.timestamp - firstFrame / fps`). */
		relTimestamp: number;
		duration: number;
		byteLength: number;
	}>;
}

export interface StoredAudioHeader {
	rendererVersion: number;
	appVersion: string;
	parts: Array<{
		decoderConfig?: {
			codec: string;
			sampleRate: number;
			numberOfChannels: number;
			descriptionBase64?: string;
		};
		packets: Array<{
			timestamp: number;
			duration: number;
			byteLength: number;
		}>;
	}>;
}

export interface DecodedCachedVideoSegment {
	segment: EncodedVideoSegment;
	raw: boolean;
	kind: 'encode' | 'splice';
	joinedIndex?: number;
	encoderConfigKey: string;
}

interface ManifestEntry {
	bytes: number;
	lastUsedAt: number;
	kind: 'video' | 'audio';
	encoderConfigKey?: string;
	hardware?: boolean;
	rendererVersion: number;
	appVersion: string;
}

interface ManifestProject {
	scope: string;
	projectId: string;
	lastUsedAt: number;
	bytes: number;
	entries: Record<string, ManifestEntry>;
}

interface StoreManifest {
	version: number;
	appVersion: string;
	projects: Record<string, ManifestProject>;
}

export interface PieceStoreFileHandle {
	getFile(): Promise<{
		size: number;
		lastModified?: number;
		text(): Promise<string>;
		arrayBuffer(): Promise<ArrayBuffer>;
	}>;
	createWritable(): Promise<{
		write(data: string | BufferSource): Promise<void>;
		close(): Promise<void>;
	}>;
}

export interface PieceStoreDirectoryHandle {
	getDirectoryHandle(
		name: string,
		options?: { create?: boolean }
	): Promise<PieceStoreDirectoryHandle>;
	getFileHandle(name: string, options?: { create?: boolean }): Promise<PieceStoreFileHandle>;
	removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
	entries?(): AsyncIterableIterator<[string, unknown]>;
}

export interface PieceStoreStorageAdapter {
	getRoot(strict?: boolean): Promise<PieceStoreDirectoryHandle | null>;
	estimateQuota(): Promise<{ usage: number; quota: number } | null>;
	now(): number;
	/** Optional cross-tab exclusive lock around manifest reads and writes. */
	withLock?<T>(name: string, fn: () => Promise<T>): Promise<T>;
}

export interface RenderAheadStoreOptions {
	/** Override SvelteKit build version (for tests simulating an app upgrade). */
	appVersion?: string;
	/** Maximum encoded bytes allowed to wait in RAM for OPFS disk writes. */
	maxPendingWriteBytes?: number;
}

const defaultAdapter: PieceStoreStorageAdapter = {
	async getRoot(strict = false) {
		try {
			const storage = globalThis.navigator?.storage;
			if (!storage?.getDirectory) return null;
			const root = await storage.getDirectory();
			return await root.getDirectoryHandle(RENDER_AHEAD_OPFS_ROOT, {
				create: true
			});
		} catch (error) {
			if (strict) throw error;
			return null;
		}
	},
	async estimateQuota() {
		try {
			const estimate = await globalThis.navigator?.storage?.estimate?.();
			if (!estimate || typeof estimate.quota !== 'number' || !Number.isFinite(estimate.quota)) {
				return null;
			}
			return {
				usage:
					typeof estimate.usage === 'number' && Number.isFinite(estimate.usage)
						? estimate.usage
						: 0,
				quota: estimate.quota
			};
		} catch {
			return null;
		}
	},
	now: () => Date.now(),
	async withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
		const locks = globalThis.navigator?.locks;
		if (locks?.request) {
			return locks.request(name, async () => fn());
		}
		return fn();
	}
};

// Standard IEEE 802.3 CRC32 table for corruption detection.
const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i;
		for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[i] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i++) {
		crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function bytesToBase64(bytes: Uint8Array): string {
	let binary = '';
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		const slice = bytes.subarray(i, Math.min(i + chunk, bytes.length));
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary);
}

function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
	const binary = atob(encoded);
	const out = new Uint8Array(new ArrayBuffer(binary.length));
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

function descriptionToBase64(description: AllowSharedBufferSource | undefined): string | undefined {
	if (!description) return undefined;
	const bytes = ArrayBuffer.isView(description)
		? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
		: new Uint8Array(description);
	return bytes.byteLength > 0 ? bytesToBase64(bytes) : undefined;
}

function safeName(value: string): string {
	return value.replace(/[^a-zA-Z0-9._-]+/g, '_');
}

function projectManifestKey(scope: string, projectId: string): string {
	return `${safeName(scope)}/${safeName(projectId)}`;
}

function videoFileName(hash: string): string {
	return `v-${safeName(hash)}.seg`;
}

function audioFileName(hash: string): string {
	return `a-${safeName(hash)}.aud`;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Serialize an encoded video segment with relative timestamps and CRC32 integrity tag. */
export function encodeVideoSegmentBinary(input: {
	segment: EncodedVideoSegment;
	firstFrame: number;
	frameCount: number;
	fps: number;
	raw: boolean;
	kind: 'encode' | 'splice';
	joinedIndex?: number;
	encoderConfigKey?: string;
	rendererVersion?: number;
	appVersion?: string;
}): Uint8Array<ArrayBuffer> {
	const { segment, firstFrame, frameCount, fps, raw, kind, joinedIndex } = input;
	const startSeconds = firstFrame / fps;
	const { decoderConfig } = segment;
	let payloadBytes = 0;
	const packetHeaders: StoredVideoSegmentHeader['packets'] = segment.packets.map((packet) => {
		payloadBytes += packet.data.byteLength;
		return {
			type: packet.type,
			relTimestamp: packet.timestamp - startSeconds,
			duration: packet.duration,
			byteLength: packet.data.byteLength
		};
	});
	const header: StoredVideoSegmentHeader = {
		rendererVersion: input.rendererVersion ?? RENDER_AHEAD_VERSION,
		appVersion: input.appVersion ?? RENDER_AHEAD_APP_VERSION,
		kind,
		raw,
		frameCount,
		encodedFrames: segment.encodedFrames,
		fps,
		joinedIndex,
		encoderConfigKey: input.encoderConfigKey ?? decoderConfigKey(decoderConfig),
		decoderConfig: {
			codec: decoderConfig.codec,
			codedWidth: decoderConfig.codedWidth,
			codedHeight: decoderConfig.codedHeight,
			displayAspectWidth: decoderConfig.displayAspectWidth,
			displayAspectHeight: decoderConfig.displayAspectHeight,
			colorSpace: decoderConfig.colorSpace,
			hardwareAcceleration: decoderConfig.hardwareAcceleration,
			optimizeForLatency: decoderConfig.optimizeForLatency,
			descriptionBase64: descriptionToBase64(decoderConfig.description)
		},
		packets: packetHeaders
	};
	const headerBytes = textEncoder.encode(JSON.stringify(header));
	const totalBytes = HEADER_PREFIX_BYTES + headerBytes.byteLength + payloadBytes;
	const buffer = new ArrayBuffer(totalBytes);
	const out = new Uint8Array(buffer);
	const view = new DataView(buffer);
	out.set(headerBytes, HEADER_PREFIX_BYTES);
	let offset = HEADER_PREFIX_BYTES + headerBytes.byteLength;
	for (const packet of segment.packets) {
		out.set(packet.data, offset);
		offset += packet.data.byteLength;
	}
	const checksum = crc32(out.subarray(HEADER_PREFIX_BYTES));
	view.setUint32(0, VIDEO_MAGIC, false);
	view.setUint32(4, FORMAT_VERSION, false);
	view.setUint32(8, headerBytes.byteLength, false);
	view.setUint32(12, checksum, false);
	return out;
}

/** Deserialize and validate a stored video segment, rebasing packet timestamps to `targetFirstFrame`. */
export function decodeVideoSegmentBinary(
	bytes: Uint8Array,
	targetIndex: number,
	targetFirstFrame: number,
	expectedFps: number,
	expectedFrameCount: number,
	expectedRendererVersion = RENDER_AHEAD_VERSION,
	expectedAppVersion = RENDER_AHEAD_APP_VERSION
): DecodedCachedVideoSegment | null {
	if (bytes.byteLength < HEADER_PREFIX_BYTES) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(0, false) !== VIDEO_MAGIC) return null;
	if (view.getUint32(4, false) !== FORMAT_VERSION) return null;
	const headerLen = view.getUint32(8, false);
	const expectedCrc = view.getUint32(12, false);
	if (headerLen === 0 || HEADER_PREFIX_BYTES + headerLen > bytes.byteLength) return null;
	if (crc32(bytes.subarray(HEADER_PREFIX_BYTES)) !== expectedCrc) return null;

	let header: StoredVideoSegmentHeader;
	try {
		// SAFETY: All required header fields and packet bounds are validated immediately below.
		header = JSON.parse(
			textDecoder.decode(bytes.subarray(HEADER_PREFIX_BYTES, HEADER_PREFIX_BYTES + headerLen))
		) as StoredVideoSegmentHeader;
	} catch {
		return null;
	}
	if (
		!header ||
		header.rendererVersion !== expectedRendererVersion ||
		header.appVersion !== expectedAppVersion ||
		header.frameCount !== expectedFrameCount ||
		Math.abs(header.fps - expectedFps) > 1e-6 ||
		!header.decoderConfig ||
		typeof header.decoderConfig.codec !== 'string' ||
		!header.decoderConfig.codec ||
		!Array.isArray(header.packets) ||
		header.packets.length === 0 ||
		header.packets[0]?.type !== 'key'
	) {
		return null;
	}

	let offset = HEADER_PREFIX_BYTES + headerLen;
	const startSeconds = targetFirstFrame / expectedFps;
	const packets: EncodedVideoSegment['packets'] = [];
	for (const meta of header.packets) {
		if (
			(meta.type !== 'key' && meta.type !== 'delta') ||
			!Number.isFinite(meta.relTimestamp) ||
			!Number.isFinite(meta.duration) ||
			!Number.isInteger(meta.byteLength) ||
			meta.byteLength < 0 ||
			offset + meta.byteLength > bytes.byteLength
		) {
			return null;
		}
		const data = new Uint8Array(new ArrayBuffer(meta.byteLength));
		data.set(bytes.subarray(offset, offset + meta.byteLength));
		offset += meta.byteLength;
		packets.push({
			data,
			type: meta.type,
			timestamp: startSeconds + meta.relTimestamp,
			duration: meta.duration
		});
	}
	if (offset !== bytes.byteLength) return null;

	let description: Uint8Array<ArrayBuffer> | undefined;
	if (header.decoderConfig.descriptionBase64) {
		try {
			description = base64ToBytes(header.decoderConfig.descriptionBase64);
		} catch {
			return null;
		}
	}
	const decoderConfig: VideoDecoderConfig = {
		codec: header.decoderConfig.codec,
		...(header.decoderConfig.codedWidth !== undefined && {
			codedWidth: header.decoderConfig.codedWidth
		}),
		...(header.decoderConfig.codedHeight !== undefined && {
			codedHeight: header.decoderConfig.codedHeight
		}),
		...(header.decoderConfig.displayAspectWidth !== undefined && {
			displayAspectWidth: header.decoderConfig.displayAspectWidth
		}),
		...(header.decoderConfig.displayAspectHeight !== undefined && {
			displayAspectHeight: header.decoderConfig.displayAspectHeight
		}),
		...(header.decoderConfig.colorSpace !== undefined && {
			colorSpace: header.decoderConfig.colorSpace
		}),
		...(header.decoderConfig.hardwareAcceleration !== undefined && {
			hardwareAcceleration: header.decoderConfig.hardwareAcceleration
		}),
		...(header.decoderConfig.optimizeForLatency !== undefined && {
			optimizeForLatency: header.decoderConfig.optimizeForLatency
		}),
		...(description !== undefined && { description })
	};

	return {
		segment: {
			index: targetIndex,
			encodedFrames: header.encodedFrames,
			decoderConfig,
			packets
		},
		raw: header.raw,
		kind: header.kind,
		joinedIndex: header.joinedIndex,
		encoderConfigKey: header.encoderConfigKey
	};
}

/** Serialize encoded audio parts with CRC32 integrity tag. */
export function encodeAudioPartsBinary(
	parts: readonly EncodedAudioPart[],
	rendererVersion = RENDER_AHEAD_VERSION,
	appVersion = RENDER_AHEAD_APP_VERSION
): Uint8Array<ArrayBuffer> {
	let payloadBytes = 0;
	const headerParts: StoredAudioHeader['parts'] = parts.map((part) => ({
		decoderConfig: part.decoderConfig
			? {
					codec: part.decoderConfig.codec,
					sampleRate: part.decoderConfig.sampleRate,
					numberOfChannels: part.decoderConfig.numberOfChannels,
					descriptionBase64: descriptionToBase64(part.decoderConfig.description)
				}
			: undefined,
		packets: part.packets.map((packet) => {
			payloadBytes += packet.data.byteLength;
			return {
				timestamp: packet.timestamp,
				duration: packet.duration,
				byteLength: packet.data.byteLength
			};
		})
	}));
	const header: StoredAudioHeader = {
		rendererVersion,
		appVersion,
		parts: headerParts
	};
	const headerBytes = textEncoder.encode(JSON.stringify(header));
	const totalBytes = HEADER_PREFIX_BYTES + headerBytes.byteLength + payloadBytes;
	const buffer = new ArrayBuffer(totalBytes);
	const out = new Uint8Array(buffer);
	const view = new DataView(buffer);
	out.set(headerBytes, HEADER_PREFIX_BYTES);
	let offset = HEADER_PREFIX_BYTES + headerBytes.byteLength;
	for (const part of parts) {
		for (const packet of part.packets) {
			out.set(packet.data, offset);
			offset += packet.data.byteLength;
		}
	}
	const checksum = crc32(out.subarray(HEADER_PREFIX_BYTES));
	view.setUint32(0, AUDIO_MAGIC, false);
	view.setUint32(4, FORMAT_VERSION, false);
	view.setUint32(8, headerBytes.byteLength, false);
	view.setUint32(12, checksum, false);
	return out;
}

/** Deserialize and validate stored audio parts. */
export function decodeAudioPartsBinary(
	bytes: Uint8Array,
	expectedRendererVersion = RENDER_AHEAD_VERSION,
	expectedAppVersion = RENDER_AHEAD_APP_VERSION
): EncodedAudioPart[] | null {
	if (bytes.byteLength < HEADER_PREFIX_BYTES) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (view.getUint32(0, false) !== AUDIO_MAGIC) return null;
	if (view.getUint32(4, false) !== FORMAT_VERSION) return null;
	const headerLen = view.getUint32(8, false);
	const expectedCrc = view.getUint32(12, false);
	if (headerLen === 0 || HEADER_PREFIX_BYTES + headerLen > bytes.byteLength) return null;
	if (crc32(bytes.subarray(HEADER_PREFIX_BYTES)) !== expectedCrc) return null;

	let header: StoredAudioHeader;
	try {
		// SAFETY: All header fields and packet byte ranges are validated immediately below.
		header = JSON.parse(
			textDecoder.decode(bytes.subarray(HEADER_PREFIX_BYTES, HEADER_PREFIX_BYTES + headerLen))
		) as StoredAudioHeader;
	} catch {
		return null;
	}
	if (
		!header ||
		header.rendererVersion !== expectedRendererVersion ||
		header.appVersion !== expectedAppVersion ||
		!Array.isArray(header.parts)
	) {
		return null;
	}
	let offset = HEADER_PREFIX_BYTES + headerLen;
	const parts: EncodedAudioPart[] = [];
	for (const partMeta of header.parts) {
		if (!Array.isArray(partMeta.packets)) return null;
		let decoderConfig: AudioDecoderConfig | undefined;
		if (partMeta.decoderConfig) {
			let description: Uint8Array<ArrayBuffer> | undefined;
			if (partMeta.decoderConfig.descriptionBase64) {
				try {
					description = base64ToBytes(partMeta.decoderConfig.descriptionBase64);
				} catch {
					return null;
				}
			}
			decoderConfig = {
				codec: partMeta.decoderConfig.codec,
				sampleRate: partMeta.decoderConfig.sampleRate,
				numberOfChannels: partMeta.decoderConfig.numberOfChannels,
				...(description !== undefined && { description })
			};
		}
		const packets: EncodedAudioPart['packets'] = [];
		for (const pkt of partMeta.packets) {
			if (
				!Number.isFinite(pkt.timestamp) ||
				!Number.isFinite(pkt.duration) ||
				!Number.isInteger(pkt.byteLength) ||
				pkt.byteLength < 0 ||
				offset + pkt.byteLength > bytes.byteLength
			) {
				return null;
			}
			const data = new Uint8Array(new ArrayBuffer(pkt.byteLength));
			data.set(bytes.subarray(offset, offset + pkt.byteLength));
			offset += pkt.byteLength;
			packets.push({ data, timestamp: pkt.timestamp, duration: pkt.duration });
		}
		parts.push({ decoderConfig, packets });
	}
	if (offset !== bytes.byteLength) return null;
	return parts;
}

function isDirectoryHandle(value: unknown): value is PieceStoreDirectoryHandle {
	return (
		value !== null &&
		typeof value === 'object' &&
		'getDirectoryHandle' in value &&
		typeof value.getDirectoryHandle === 'function' &&
		'getFileHandle' in value &&
		typeof value.getFileHandle === 'function'
	);
}

function isFileHandle(value: unknown): value is PieceStoreFileHandle {
	return (
		value !== null &&
		typeof value === 'object' &&
		'getFile' in value &&
		typeof value.getFile === 'function'
	);
}

interface InFlightWrite {
	getBytes: () => Uint8Array<ArrayBuffer>;
	approxBytes: number;
	kind: 'video' | 'audio';
	encoderConfigKey?: string;
	hardware?: boolean;
}

interface DeferredWrite {
	scope: string;
	projectId: string;
	fileName: string;
	cacheKey: string;
	entry: InFlightWrite;
	kind: 'video' | 'audio';
	encoderConfigKey?: string;
	hardware?: boolean;
	runId?: string;
	resolve: (written: boolean) => void;
}

interface PendingTouch {
	scope: string;
	projectId: string;
	fileName: string;
	bytes: number;
	kind: 'video' | 'audio';
	encoderConfigKey?: string;
	at: number;
}

const DEFERRED_EXPORT_FLUSH_DELAY_MS = 80;
/** Share of the RAM cap that may wait during an export before it is written out. */
const EXPORT_FLUSH_SHARE = 0.25;
const TOUCH_FLUSH_DELAY_MS = 250;

export class RenderAheadPieceStore {
	private manifest: StoreManifest | null = null;
	private initPromise: Promise<StoreManifest> | null = null;
	private writeChain: Promise<void> = Promise.resolve();
	private pendingWriteBytes = 0;
	private exportBatchDepth = 0;
	private readonly inFlightWrites = new Map<string, InFlightWrite>();
	private readonly deferredWrites: DeferredWrite[] = [];
	private deferredFlushTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly pendingTouches = new Map<string, PendingTouch>();
	private touchFlushTimer: ReturnType<typeof setTimeout> | null = null;
	private readonly runFiles = new Map<string, Set<string>>();
	private readonly exhaustedRuns = new Set<string>();
	private readonly appVersion: string;
	private readonly maxPendingWriteBytes: number;

	constructor(
		private readonly adapter: PieceStoreStorageAdapter = defaultAdapter,
		options?: RenderAheadStoreOptions
	) {
		this.appVersion = options?.appVersion ?? RENDER_AHEAD_APP_VERSION;
		this.maxPendingWriteBytes =
			options?.maxPendingWriteBytes ?? RENDER_AHEAD_MAX_PENDING_WRITE_BYTES;
	}

	/** Current encoded bytes waiting in RAM for OPFS disk writes (exported for tests). */
	get queuedWriteBytes(): number {
		return this.pendingWriteBytes;
	}

	private emptyManifest(): StoreManifest {
		return {
			version: FORMAT_VERSION,
			appVersion: this.appVersion,
			projects: {}
		};
	}

	private withStoreLock<T>(fn: () => Promise<T>): Promise<T> {
		if (this.adapter.withLock) return this.adapter.withLock(STORE_LOCK_NAME, fn);
		return fn();
	}

	private inFlightKey(scope: string, projectId: string, fileName: string): string {
		return `${projectManifestKey(scope, projectId)}/${fileName}`;
	}

	private trackRunFile(runId: string, fileName: string): void {
		let files = this.runFiles.get(runId);
		if (!files) {
			if (this.runFiles.size >= MAX_TRACKED_RUNS) {
				const oldest = this.runFiles.keys().next().value;
				if (oldest !== undefined) {
					this.runFiles.delete(oldest);
					this.exhaustedRuns.delete(oldest);
				}
			}
			files = new Set();
			this.runFiles.set(runId, files);
		}
		files.add(fileName);
	}

	/** Release per-run tracking state after an export or render-ahead pass finishes. */
	endWriteRun(runId: string): void {
		this.runFiles.delete(runId);
		this.exhaustedRuns.delete(runId);
	}

	private async loadManifest(): Promise<StoreManifest> {
		if (this.manifest) return this.manifest;
		if (!this.initPromise) {
			this.initPromise = this.withStoreLock(() => this.openAndReconcileLocked()).then((loaded) => {
				this.manifest = loaded;
				return loaded;
			});
		}
		return this.initPromise;
	}

	private async readManifestFromDisk(root: PieceStoreDirectoryHandle): Promise<{
		manifest: StoreManifest;
		versionMatched: boolean;
		existed: boolean;
	}> {
		try {
			const handle = await root.getFileHandle(MANIFEST_FILE);
			const file = await handle.getFile();
			// SAFETY: Manifest version, appVersion, and projects object are validated before returning.
			const parsed = JSON.parse(await file.text()) as StoreManifest;
			if (
				parsed &&
				parsed.version === FORMAT_VERSION &&
				parsed.appVersion === this.appVersion &&
				parsed.projects &&
				typeof parsed.projects === 'object'
			) {
				return { manifest: parsed, versionMatched: true, existed: true };
			}
			return {
				manifest: this.emptyManifest(),
				versionMatched: false,
				existed: true
			};
		} catch {
			return {
				manifest: this.emptyManifest(),
				versionMatched: false,
				existed: false
			};
		}
	}

	private async purgeRootEntries(root: PieceStoreDirectoryHandle): Promise<boolean> {
		let removed = false;
		try {
			const iter = root.entries?.();
			if (iter) {
				for await (const [name] of iter) {
					await root.removeEntry(name, { recursive: true }).catch(() => undefined);
					removed = true;
				}
			}
		} catch {
			// Ignore cleanup errors on unavailable/partial directories.
		}
		return removed;
	}

	/**
	 * Open the store once under the cross-tab lock:
	 * - On a new app build (`appVersion` mismatch or legacy format), purge all old pieces.
	 * - Otherwise, scan the real OPFS folders (names and sizes only) so files written by other
	 *   tabs are always tracked and counted against the storage budget.
	 */
	private async openAndReconcileLocked(): Promise<StoreManifest> {
		const root = await this.adapter.getRoot();
		if (!root) return this.emptyManifest();
		const { manifest, versionMatched, existed } = await this.readManifestFromDisk(root);
		if (!versionMatched) {
			const hadEntries = await this.purgeRootEntries(root);
			if (existed || hadEntries) {
				await this.saveManifest(root, manifest);
			}
			return manifest;
		}
		const changed = await this.reconcileWithDiskLocked(root, manifest);
		if (changed) {
			await this.saveManifest(root, manifest);
		}
		return manifest;
	}

	private async reconcileWithDiskLocked(
		root: PieceStoreDirectoryHandle,
		manifest: StoreManifest
	): Promise<boolean> {
		const rootIter = root.entries?.();
		if (!rootIter) return false;
		const now = this.adapter.now();
		let changed = false;

		const seenProjects = new Set<string>();
		try {
			for await (const [scopeDirName, scopeHandle] of rootIter) {
				if (scopeDirName === MANIFEST_FILE || !isDirectoryHandle(scopeHandle)) continue;
				const scopeIter = scopeHandle.entries?.();
				if (!scopeIter) continue;
				for await (const [projectDirName, projectHandle] of scopeIter) {
					if (!isDirectoryHandle(projectHandle)) continue;
					const projKey = `${scopeDirName}/${projectDirName}`;
					seenProjects.add(projKey);
					const projectIter = projectHandle.entries?.();
					if (!projectIter) continue;

					let project = manifest.projects[projKey];
					const seenFiles = new Set<string>();
					let projectBytes = 0;

					for await (const [fileName, fileHandle] of projectIter) {
						if (!isFileHandle(fileHandle)) continue;
						let size = 0;
						let modified = now;
						try {
							const file = await fileHandle.getFile();
							size = file.size;
							if (typeof file.lastModified === 'number' && file.lastModified > 0) {
								modified = file.lastModified;
							}
						} catch {
							continue;
						}
						seenFiles.add(fileName);
						projectBytes += size;
						if (!project) {
							project = manifest.projects[projKey] = {
								scope: scopeDirName,
								projectId: projectDirName,
								lastUsedAt: modified,
								bytes: 0,
								entries: {}
							};
							changed = true;
						}
						const existing = project.entries[fileName];
						if (!existing || existing.bytes !== size) {
							project.entries[fileName] = {
								bytes: size,
								lastUsedAt: existing?.lastUsedAt ?? modified,
								kind: fileName.startsWith('a-') ? 'audio' : 'video',
								encoderConfigKey: existing?.encoderConfigKey,
								rendererVersion: existing?.rendererVersion ?? RENDER_AHEAD_VERSION,
								appVersion: existing?.appVersion ?? this.appVersion
							};
							changed = true;
						}
					}

					if (project) {
						for (const fileName of Object.keys(project.entries)) {
							if (!seenFiles.has(fileName)) {
								delete project.entries[fileName];
								changed = true;
							}
						}
						if (seenFiles.size === 0) {
							delete manifest.projects[projKey];
							changed = true;
						} else if (project.bytes !== projectBytes) {
							project.bytes = projectBytes;
							changed = true;
						}
					}
				}
			}
		} catch {
			return changed;
		}

		for (const key of Object.keys(manifest.projects)) {
			if (!seenProjects.has(key)) {
				delete manifest.projects[key];
				changed = true;
			}
		}
		return changed;
	}

	/** Inside a cross-tab lock, ensure init has run and load the freshest manifest from disk. */
	private async freshManifestLocked(root: PieceStoreDirectoryHandle): Promise<StoreManifest> {
		if (!this.manifest) {
			const opened = await this.openAndReconcileLocked();
			this.manifest = opened;
			return opened;
		}
		const { manifest, versionMatched } = await this.readManifestFromDisk(root);
		if (versionMatched) {
			this.manifest = manifest;
			return manifest;
		}
		await this.purgeRootEntries(root);
		this.manifest = manifest;
		return manifest;
	}

	private async saveManifest(
		root: PieceStoreDirectoryHandle | null,
		manifest: StoreManifest,
		strict = false
	): Promise<void> {
		if (!root) return;
		try {
			const handle = await root.getFileHandle(MANIFEST_FILE, { create: true });
			const writable = await handle.createWritable();
			await writable.write(JSON.stringify(manifest));
			await writable.close();
		} catch (error) {
			if (strict) throw error;
			// Quota or unavailable OPFS must never fail an export.
		}
	}

	private async projectDir(
		scope: string,
		projectId: string,
		create: boolean,
		existingRoot?: PieceStoreDirectoryHandle | null
	): Promise<PieceStoreDirectoryHandle | null> {
		const root = existingRoot !== undefined ? existingRoot : await this.adapter.getRoot();
		if (!root) return null;
		try {
			const scopeDir = await root.getDirectoryHandle(safeName(scope), {
				create
			});
			return await scopeDir.getDirectoryHandle(safeName(projectId), { create });
		} catch {
			return null;
		}
	}

	private totalTrackedBytes(manifest: StoreManifest): number {
		let total = 0;
		for (const project of Object.values(manifest.projects)) total += project.bytes;
		return total;
	}

	private async budgetBytesForManifest(manifest: StoreManifest): Promise<number> {
		const estimate = await this.adapter.estimateQuota();
		if (!estimate) return RENDER_AHEAD_MAX_BYTES;
		const tracked = this.totalTrackedBytes(manifest);
		const freeBeforeCache = Math.max(0, estimate.quota - estimate.usage) + tracked;
		return Math.min(RENDER_AHEAD_MAX_BYTES, Math.floor(freeBeforeCache * RENDER_AHEAD_QUOTA_SHARE));
	}

	/** Compute the storage budget: smaller of 4 GiB and 10% of available quota. */
	async budgetBytes(): Promise<number> {
		const manifest = await this.loadManifest();
		return this.budgetBytesForManifest(manifest);
	}

	/** Check whether a video piece exists and matches the expected renderer/app/encoder setup without reading its packets. */
	async hasVideoSegment(
		scope: string,
		projectId: string,
		hash: string,
		expectedEncoderConfigKey?: string
	): Promise<boolean> {
		const fileName = videoFileName(hash);
		const inFlight = this.inFlightWrites.get(this.inFlightKey(scope, projectId, fileName));
		if (inFlight && inFlight.kind === 'video') {
			if (
				expectedEncoderConfigKey &&
				inFlight.encoderConfigKey &&
				inFlight.encoderConfigKey !== expectedEncoderConfigKey
			) {
				return false;
			}
			return true;
		}
		const manifest = await this.loadManifest();
		const projKey = projectManifestKey(scope, projectId);
		const entry = manifest.projects[projKey]?.entries[fileName];
		if (entry) {
			if (entry.rendererVersion !== RENDER_AHEAD_VERSION || entry.appVersion !== this.appVersion) {
				return false;
			}
			if (
				expectedEncoderConfigKey &&
				entry.encoderConfigKey &&
				entry.encoderConfigKey !== expectedEncoderConfigKey
			) {
				return false;
			}
			// Verify the backing OPFS file still exists (e.g. if evicted externally).
			const dir = await this.projectDir(scope, projectId, false);
			if (!dir) return false;
			try {
				await dir.getFileHandle(fileName);
				return true;
			} catch {
				return false;
			}
		}
		// Fallback check in OPFS in case another tab wrote the piece after our manifest loaded.
		const dir = await this.projectDir(scope, projectId, false);
		if (!dir) return false;
		try {
			const file = await (await dir.getFileHandle(fileName)).getFile();
			return file.size > HEADER_PREFIX_BYTES;
		} catch {
			return false;
		}
	}

	/**
	 * Batch readiness check for many video segments: opens the project directory and lists its
	 * entries once instead of issuing thousands of parallel OPFS IPC lookups on long timelines.
	 */
	async hasVideoSegments(
		scope: string,
		projectId: string,
		checks: ReadonlyArray<{ hash: string; expectedEncoderConfigKey?: string }>
	): Promise<boolean[]> {
		if (checks.length === 0) return [];
		const results = new Array<boolean>(checks.length).fill(false);
		const unresolved: Array<{
			index: number;
			fileName: string;
			expectedEncoderConfigKey?: string;
		}> = [];
		for (let i = 0; i < checks.length; i++) {
			const check = checks[i]!;
			const fileName = videoFileName(check.hash);
			const inFlight = this.inFlightWrites.get(this.inFlightKey(scope, projectId, fileName));
			if (inFlight && inFlight.kind === 'video') {
				results[i] =
					!check.expectedEncoderConfigKey ||
					!inFlight.encoderConfigKey ||
					inFlight.encoderConfigKey === check.expectedEncoderConfigKey;
				continue;
			}
			unresolved.push({
				index: i,
				fileName,
				expectedEncoderConfigKey: check.expectedEncoderConfigKey
			});
		}
		if (unresolved.length === 0) return results;

		const manifest = await this.loadManifest();
		const projKey = projectManifestKey(scope, projectId);
		const projectEntries = manifest.projects[projKey]?.entries;
		const dir = await this.projectDir(scope, projectId, false);
		if (!dir) return results;

		let diskFiles: Map<string, PieceStoreFileHandle | null> | null = null;
		if (dir.entries) {
			diskFiles = new Map();
			try {
				for await (const [name, handle] of dir.entries()) {
					diskFiles.set(name, isFileHandle(handle) ? handle : null);
				}
			} catch {
				diskFiles = null;
			}
		}

		for (const item of unresolved) {
			const entry = projectEntries?.[item.fileName];
			if (entry) {
				if (
					entry.rendererVersion !== RENDER_AHEAD_VERSION ||
					entry.appVersion !== this.appVersion
				) {
					continue;
				}
				if (
					item.expectedEncoderConfigKey &&
					entry.encoderConfigKey &&
					entry.encoderConfigKey !== item.expectedEncoderConfigKey
				) {
					continue;
				}
				if (diskFiles) {
					results[item.index] = diskFiles.has(item.fileName);
				} else {
					try {
						await dir.getFileHandle(item.fileName);
						results[item.index] = true;
					} catch {
						results[item.index] = false;
					}
				}
				continue;
			}
			if (diskFiles) {
				const handle = diskFiles.get(item.fileName);
				if (!handle) continue;
				try {
					const file = await handle.getFile();
					results[item.index] = file.size > HEADER_PREFIX_BYTES;
				} catch {
					results[item.index] = false;
				}
			} else {
				try {
					const file = await (await dir.getFileHandle(item.fileName)).getFile();
					results[item.index] = file.size > HEADER_PREFIX_BYTES;
				} catch {
					results[item.index] = false;
				}
			}
		}
		return results;
	}

	/** Check whether a cached audio mix exists without reading its packets. */
	async hasAudio(scope: string, projectId: string, hash: string): Promise<boolean> {
		const fileName = audioFileName(hash);
		if (this.inFlightWrites.has(this.inFlightKey(scope, projectId, fileName))) return true;
		await this.loadManifest();
		const dir = await this.projectDir(scope, projectId, false);
		if (!dir) return false;
		try {
			const file = await (await dir.getFileHandle(fileName)).getFile();
			return file.size > HEADER_PREFIX_BYTES;
		} catch {
			return false;
		}
	}

	/** Read and validate a cached video segment, returning null (and purging it) if missing or corrupt. */
	async readVideoSegment(input: {
		scope: string;
		projectId: string;
		hash: string;
		targetIndex: number;
		targetFirstFrame: number;
		fps: number;
		frameCount: number;
		expectedEncoderConfigKey?: string;
	}): Promise<DecodedCachedVideoSegment | null> {
		const { scope, projectId, hash, targetIndex, targetFirstFrame, fps, frameCount } = input;
		const fileName = videoFileName(hash);
		const inFlight = this.inFlightWrites.get(this.inFlightKey(scope, projectId, fileName));
		if (inFlight && inFlight.kind === 'video') {
			const decoded = decodeVideoSegmentBinary(
				inFlight.getBytes(),
				targetIndex,
				targetFirstFrame,
				fps,
				frameCount,
				RENDER_AHEAD_VERSION,
				this.appVersion
			);
			if (
				decoded &&
				(!input.expectedEncoderConfigKey ||
					decoded.encoderConfigKey === input.expectedEncoderConfigKey)
			) {
				return decoded;
			}
		}
		await this.loadManifest();
		const dir = await this.projectDir(scope, projectId, false);
		if (!dir) return null;
		let bytes: Uint8Array;
		try {
			const handle = await dir.getFileHandle(fileName);
			const file = await handle.getFile();
			bytes = new Uint8Array(await file.arrayBuffer());
		} catch {
			return null;
		}
		const decoded = decodeVideoSegmentBinary(
			bytes,
			targetIndex,
			targetFirstFrame,
			fps,
			frameCount,
			RENDER_AHEAD_VERSION,
			this.appVersion
		);
		if (
			!decoded ||
			(input.expectedEncoderConfigKey &&
				decoded.encoderConfigKey !== input.expectedEncoderConfigKey)
		) {
			await this.removeEntry(scope, projectId, fileName);
			return null;
		}
		this.touch(scope, projectId, fileName, bytes.byteLength, 'video', decoded.encoderConfigKey);
		return decoded;
	}

	/** Persist an encoded or spliced video segment, enforcing the storage budget and RAM write cap. */
	writeVideoSegment(input: {
		scope: string;
		projectId: string;
		hash: string;
		segment: EncodedVideoSegment;
		firstFrame: number;
		frameCount: number;
		fps: number;
		raw: boolean;
		kind: 'encode' | 'splice';
		joinedIndex?: number;
		encoderConfigKey?: string;
		hardware?: boolean;
		runId?: string;
	}): Promise<boolean> {
		if (input.segment.fallbackFonts) return Promise.resolve(false);
		if (input.runId && this.exhaustedRuns.has(input.runId)) {
			return Promise.resolve(false);
		}
		// Estimate serialized size before copying packet payloads so over-cap saves cost zero RAM.
		let approxBytes = HEADER_PREFIX_BYTES + 1024;
		for (const pkt of input.segment.packets) approxBytes += pkt.data.byteLength + 48;
		if (this.pendingWriteBytes + approxBytes > this.maxPendingWriteBytes) {
			return Promise.resolve(false);
		}
		const fileName = videoFileName(input.hash);
		const encoderKey = input.encoderConfigKey ?? decoderConfigKey(input.segment.decoderConfig);
		if (this.exportBatchDepth > 0) {
			let cached: Uint8Array<ArrayBuffer> | null = null;
			const getBytes = (): Uint8Array<ArrayBuffer> => {
				cached ??= encodeVideoSegmentBinary({
					segment: input.segment,
					firstFrame: input.firstFrame,
					frameCount: input.frameCount,
					fps: input.fps,
					raw: input.raw,
					kind: input.kind,
					joinedIndex: input.joinedIndex,
					encoderConfigKey: input.encoderConfigKey,
					appVersion: this.appVersion
				});
				return cached;
			};
			return this.queueDeferredWrite(
				input.scope,
				input.projectId,
				fileName,
				approxBytes,
				getBytes,
				'video',
				encoderKey,
				input.runId,
				input.hardware
			);
		}
		const bytes = encodeVideoSegmentBinary({
			segment: input.segment,
			firstFrame: input.firstFrame,
			frameCount: input.frameCount,
			fps: input.fps,
			raw: input.raw,
			kind: input.kind,
			joinedIndex: input.joinedIndex,
			encoderConfigKey: input.encoderConfigKey,
			appVersion: this.appVersion
		});
		return this.writeBytes(
			input.scope,
			input.projectId,
			fileName,
			bytes,
			'video',
			encoderKey,
			input.runId,
			input.hardware
		);
	}

	/** Read and validate a cached encoded audio mix, returning null (and purging) if missing or corrupt. */
	async readAudio(
		scope: string,
		projectId: string,
		hash: string
	): Promise<EncodedAudioPart[] | null> {
		const fileName = audioFileName(hash);
		const inFlight = this.inFlightWrites.get(this.inFlightKey(scope, projectId, fileName));
		if (inFlight && inFlight.kind === 'audio') {
			const decoded = decodeAudioPartsBinary(
				inFlight.getBytes(),
				RENDER_AHEAD_VERSION,
				this.appVersion
			);
			if (decoded) return decoded;
		}
		await this.loadManifest();
		const dir = await this.projectDir(scope, projectId, false);
		if (!dir) return null;
		let bytes: Uint8Array;
		try {
			const handle = await dir.getFileHandle(fileName);
			const file = await handle.getFile();
			bytes = new Uint8Array(await file.arrayBuffer());
		} catch {
			return null;
		}
		const decoded = decodeAudioPartsBinary(bytes, RENDER_AHEAD_VERSION, this.appVersion);
		if (!decoded) {
			await this.removeEntry(scope, projectId, fileName);
			return null;
		}
		this.touch(scope, projectId, fileName, bytes.byteLength, 'audio');
		return decoded;
	}

	/** Persist encoded audio parts, enforcing the storage budget and RAM write cap. */
	writeAudio(
		scope: string,
		projectId: string,
		hash: string,
		parts: readonly EncodedAudioPart[],
		runId?: string
	): Promise<boolean> {
		if (runId && this.exhaustedRuns.has(runId)) {
			return Promise.resolve(false);
		}
		let approxBytes = HEADER_PREFIX_BYTES + 1024;
		for (const part of parts) {
			for (const pkt of part.packets) approxBytes += pkt.data.byteLength + 32;
		}
		if (this.pendingWriteBytes + approxBytes > this.maxPendingWriteBytes) {
			return Promise.resolve(false);
		}
		const fileName = audioFileName(hash);
		if (this.exportBatchDepth > 0) {
			let cached: Uint8Array<ArrayBuffer> | null = null;
			const getBytes = (): Uint8Array<ArrayBuffer> => {
				cached ??= encodeAudioPartsBinary(parts, RENDER_AHEAD_VERSION, this.appVersion);
				return cached;
			};
			return this.queueDeferredWrite(
				scope,
				projectId,
				fileName,
				approxBytes,
				getBytes,
				'audio',
				undefined,
				runId
			);
		}
		const bytes = encodeAudioPartsBinary(parts, RENDER_AHEAD_VERSION, this.appVersion);
		return this.writeBytes(scope, projectId, fileName, bytes, 'audio', undefined, runId);
	}

	/**
	 * Collect pieces while an export is writing its output file, so that a short one never waits
	 * for the disk. Queued pieces are readable in RAM at once. They are written in batches: when
	 * the queue fills, and once the export ends.
	 */
	beginExportWriteBatch(): void {
		this.exportBatchDepth += 1;
		if (this.deferredFlushTimer !== null) {
			clearTimeout(this.deferredFlushTimer);
			this.deferredFlushTimer = null;
		}
	}

	/** End an active export write batch and schedule a single background OPFS flush. */
	endExportWriteBatch(delayMs = DEFERRED_EXPORT_FLUSH_DELAY_MS): void {
		this.exportBatchDepth = Math.max(0, this.exportBatchDepth - 1);
		if (this.exportBatchDepth === 0 && this.deferredWrites.length > 0) {
			this.scheduleDeferredFlush(delayMs);
		}
	}

	private queueDeferredWrite(
		scope: string,
		projectId: string,
		fileName: string,
		approxBytes: number,
		getBytes: () => Uint8Array<ArrayBuffer>,
		kind: 'video' | 'audio',
		encoderConfigKey?: string,
		runId?: string,
		hardware?: boolean
	): Promise<boolean> {
		if (runId && this.exhaustedRuns.has(runId)) return Promise.resolve(false);
		if (this.pendingWriteBytes + approxBytes > this.maxPendingWriteBytes) {
			return Promise.resolve(false);
		}
		const cacheKey = this.inFlightKey(scope, projectId, fileName);
		const entry: InFlightWrite = {
			getBytes,
			approxBytes,
			kind,
			encoderConfigKey,
			hardware
		};
		this.pendingWriteBytes += approxBytes;
		this.inFlightWrites.set(cacheKey, entry);
		const saved = new Promise<boolean>((resolve) => {
			this.deferredWrites.push({
				scope,
				projectId,
				fileName,
				cacheKey,
				entry,
				kind,
				encoderConfigKey,
				hardware,
				runId,
				resolve
			});
		});
		// A long export makes far more than fits in RAM. Waiting for its end would drop the rest.
		if (this.pendingWriteBytes >= this.maxPendingWriteBytes * EXPORT_FLUSH_SHARE)
			this.enqueueDeferredFlush();
		return saved;
	}

	private scheduleDeferredFlush(delayMs: number): void {
		if (this.deferredFlushTimer !== null) clearTimeout(this.deferredFlushTimer);
		this.deferredFlushTimer = setTimeout(() => {
			this.deferredFlushTimer = null;
			this.enqueueDeferredFlush();
		}, delayMs);
	}

	private enqueueDeferredFlush(): void {
		if (this.deferredWrites.length === 0) return;
		const batch = this.deferredWrites.splice(0);
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				try {
					await this.withStoreLock(async () => {
						const root = await this.adapter.getRoot();
						if (!root) {
							for (const item of batch) item.resolve(false);
							return;
						}
						const manifest = await this.freshManifestLocked(root);
						let dirty = false;
						for (const item of batch) {
							let written = false;
							try {
								if (item.runId && this.exhaustedRuns.has(item.runId)) {
									continue;
								}
								const bytes = item.entry.getBytes();
								const budget = await this.budgetBytesForManifest(manifest);
								if (bytes.byteLength > budget || budget <= 0) {
									if (item.runId) this.exhaustedRuns.add(item.runId);
									continue;
								}
								const projKey = projectManifestKey(item.scope, item.projectId);
								const protectedFiles = item.runId ? this.runFiles.get(item.runId) : undefined;
								const { fits, evicted } = await this.enforceBudgetLocked(
									root,
									manifest,
									projKey,
									item.fileName,
									bytes.byteLength,
									budget,
									protectedFiles
								);
								if (evicted) dirty = true;
								if (!fits) {
									if (item.runId) this.exhaustedRuns.add(item.runId);
									continue;
								}
								const dir = await this.projectDir(item.scope, item.projectId, true, root);
								if (!dir) continue;
								try {
									const handle = await dir.getFileHandle(item.fileName, {
										create: true
									});
									const writable = await handle.createWritable();
									await writable.write(bytes);
									await writable.close();
								} catch {
									continue;
								}
								const now = this.adapter.now();
								const project = (manifest.projects[projKey] ??= {
									scope: item.scope,
									projectId: item.projectId,
									lastUsedAt: now,
									bytes: 0,
									entries: {}
								});
								const prev = project.entries[item.fileName];
								if (prev) project.bytes = Math.max(0, project.bytes - prev.bytes);
								const nextEntry: ManifestEntry = {
									bytes: bytes.byteLength,
									lastUsedAt: now,
									kind: item.kind,
									encoderConfigKey: item.encoderConfigKey,
									rendererVersion: RENDER_AHEAD_VERSION,
									appVersion: this.appVersion
								};
								if (item.hardware) nextEntry.hardware = true;
								project.entries[item.fileName] = nextEntry;
								project.bytes += bytes.byteLength;
								project.lastUsedAt = now;
								if (item.runId) this.trackRunFile(item.runId, item.fileName);
								dirty = true;
								written = true;
							} finally {
								item.resolve(written);
								this.pendingWriteBytes = Math.max(
									0,
									this.pendingWriteBytes - item.entry.approxBytes
								);
								if (this.inFlightWrites.get(item.cacheKey) === item.entry) {
									this.inFlightWrites.delete(item.cacheKey);
								}
							}
						}
						if (dirty) await this.saveManifest(root, manifest);
					});
				} finally {
					for (const item of batch) {
						if (this.inFlightWrites.get(item.cacheKey) === item.entry) {
							this.pendingWriteBytes = Math.max(0, this.pendingWriteBytes - item.entry.approxBytes);
							this.inFlightWrites.delete(item.cacheKey);
							item.resolve(false);
						}
					}
				}
			});
	}

	private cancelDeferredMatching(predicate: (item: DeferredWrite) => boolean): void {
		for (let i = this.deferredWrites.length - 1; i >= 0; i--) {
			const item = this.deferredWrites[i]!;
			if (!predicate(item)) continue;
			this.deferredWrites.splice(i, 1);
			this.pendingWriteBytes = Math.max(0, this.pendingWriteBytes - item.entry.approxBytes);
			if (this.inFlightWrites.get(item.cacheKey) === item.entry) {
				this.inFlightWrites.delete(item.cacheKey);
			}
			item.resolve(false);
		}
	}

	private writeBytes(
		scope: string,
		projectId: string,
		fileName: string,
		bytes: Uint8Array<ArrayBuffer>,
		kind: 'video' | 'audio',
		encoderConfigKey?: string,
		runId?: string,
		hardware?: boolean
	): Promise<boolean> {
		if (runId && this.exhaustedRuns.has(runId)) return Promise.resolve(false);
		if (this.pendingWriteBytes + bytes.byteLength > this.maxPendingWriteBytes) {
			return Promise.resolve(false);
		}
		const cacheKey = this.inFlightKey(scope, projectId, fileName);
		const entry: InFlightWrite = {
			getBytes: () => bytes,
			approxBytes: bytes.byteLength,
			kind,
			encoderConfigKey,
			hardware
		};
		this.pendingWriteBytes += bytes.byteLength;
		this.inFlightWrites.set(cacheKey, entry);

		let written = false;
		const next = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				try {
					if (runId && this.exhaustedRuns.has(runId)) return;
					await this.withStoreLock(async () => {
						const root = await this.adapter.getRoot();
						if (!root) return;
						const manifest = await this.freshManifestLocked(root);
						const budget = await this.budgetBytesForManifest(manifest);
						if (bytes.byteLength > budget || budget <= 0) {
							if (runId) this.exhaustedRuns.add(runId);
							return;
						}
						const projKey = projectManifestKey(scope, projectId);
						const protectedFiles = runId ? this.runFiles.get(runId) : undefined;
						const { fits, evicted } = await this.enforceBudgetLocked(
							root,
							manifest,
							projKey,
							fileName,
							bytes.byteLength,
							budget,
							protectedFiles
						);
						if (!fits) {
							if (runId) this.exhaustedRuns.add(runId);
							if (evicted) await this.saveManifest(root, manifest);
							return;
						}
						const dir = await this.projectDir(scope, projectId, true, root);
						if (!dir) return;
						try {
							const handle = await dir.getFileHandle(fileName, {
								create: true
							});
							const writable = await handle.createWritable();
							await writable.write(bytes);
							await writable.close();
						} catch {
							return;
						}
						const now = this.adapter.now();
						const project = (manifest.projects[projKey] ??= {
							scope,
							projectId,
							lastUsedAt: now,
							bytes: 0,
							entries: {}
						});
						const prev = project.entries[fileName];
						if (prev) project.bytes = Math.max(0, project.bytes - prev.bytes);
						const nextEntry: ManifestEntry = {
							bytes: bytes.byteLength,
							lastUsedAt: now,
							kind,
							encoderConfigKey,
							rendererVersion: RENDER_AHEAD_VERSION,
							appVersion: this.appVersion
						};
						if (hardware) nextEntry.hardware = true;
						project.entries[fileName] = nextEntry;
						project.bytes += bytes.byteLength;
						project.lastUsedAt = now;
						if (runId) this.trackRunFile(runId, fileName);
						await this.saveManifest(root, manifest);
						written = true;
					});
				} finally {
					this.pendingWriteBytes = Math.max(0, this.pendingWriteBytes - bytes.byteLength);
					if (this.inFlightWrites.get(cacheKey) === entry) {
						this.inFlightWrites.delete(cacheKey);
					}
				}
			});
		this.writeChain = next.then(() => undefined);
		return next.then(() => written);
	}

	/**
	 * Evict oldest other projects first, then stale entries in the current project that were not
	 * written by the current run. Never evicts pieces from the same run; stops saving when full.
	 */
	private async enforceBudgetLocked(
		root: PieceStoreDirectoryHandle,
		manifest: StoreManifest,
		activeProjectKey: string,
		incomingFileName: string,
		incomingBytes: number,
		budget: number,
		protectedFiles?: ReadonlySet<string>
	): Promise<{ fits: boolean; evicted: boolean }> {
		const existingSameFile =
			manifest.projects[activeProjectKey]?.entries[incomingFileName]?.bytes ?? 0;
		let total = Math.max(0, this.totalTrackedBytes(manifest) - existingSameFile);
		if (total + incomingBytes <= budget) return { fits: true, evicted: false };

		let evicted = false;
		const others = Object.entries(manifest.projects)
			.filter(([key]) => key !== activeProjectKey)
			.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);

		for (const [key, project] of others) {
			if (total + incomingBytes <= budget) break;
			const slash = key.indexOf('/');
			const scopeDirName = slash > 0 ? key.slice(0, slash) : safeName(project.scope);
			const projectDirName = slash > 0 ? key.slice(slash + 1) : safeName(project.projectId);
			try {
				const scopeDir = await root.getDirectoryHandle(scopeDirName);
				await scopeDir.removeEntry(projectDirName, { recursive: true });
			} catch {
				// Already gone.
			}
			total = Math.max(0, total - project.bytes);
			delete manifest.projects[key];
			evicted = true;
		}

		if (total + incomingBytes <= budget) return { fits: true, evicted };
		const active = manifest.projects[activeProjectKey];
		if (!active) return { fits: total + incomingBytes <= budget, evicted };

		const dir = await this.projectDir(active.scope, active.projectId, false, root);
		const entries = Object.entries(active.entries)
			.filter(([fileName]) => fileName !== incomingFileName && !protectedFiles?.has(fileName))
			.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
		for (const [fileName, entry] of entries) {
			if (total + incomingBytes <= budget) break;
			if (dir) {
				try {
					await dir.removeEntry(fileName);
				} catch {
					// Already gone.
				}
			}
			active.bytes = Math.max(0, active.bytes - entry.bytes);
			total = Math.max(0, total - entry.bytes);
			delete active.entries[fileName];
			evicted = true;
		}
		return { fits: total + incomingBytes <= budget, evicted };
	}

	private touch(
		scope: string,
		projectId: string,
		fileName: string,
		bytes: number,
		kind: 'video' | 'audio',
		encoderConfigKey?: string
	): void {
		const key = this.inFlightKey(scope, projectId, fileName);
		this.pendingTouches.set(key, {
			scope,
			projectId,
			fileName,
			bytes,
			kind,
			encoderConfigKey,
			at: this.adapter.now()
		});
		if (this.touchFlushTimer === null) {
			this.touchFlushTimer = setTimeout(() => {
				this.touchFlushTimer = null;
				this.enqueueTouchFlush();
			}, TOUCH_FLUSH_DELAY_MS);
		}
	}

	private enqueueTouchFlush(): void {
		if (this.pendingTouches.size === 0) return;
		const touches = [...this.pendingTouches.values()];
		this.pendingTouches.clear();
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				await this.withStoreLock(async () => {
					const root = await this.adapter.getRoot();
					if (!root) return;
					const manifest = await this.freshManifestLocked(root);
					for (const item of touches) {
						const projKey = projectManifestKey(item.scope, item.projectId);
						const project = (manifest.projects[projKey] ??= {
							scope: item.scope,
							projectId: item.projectId,
							lastUsedAt: item.at,
							bytes: 0,
							entries: {}
						});
						const prev = project.entries[item.fileName];
						if (!prev) {
							project.entries[item.fileName] = {
								bytes: item.bytes,
								lastUsedAt: item.at,
								kind: item.kind,
								encoderConfigKey: item.encoderConfigKey,
								rendererVersion: RENDER_AHEAD_VERSION,
								appVersion: this.appVersion
							};
							project.bytes += item.bytes;
						} else {
							prev.lastUsedAt = Math.max(prev.lastUsedAt, item.at);
						}
						project.lastUsedAt = Math.max(project.lastUsedAt, item.at);
					}
					await this.saveManifest(root, manifest);
				});
			});
	}

	private async removeEntry(scope: string, projectId: string, fileName: string): Promise<void> {
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				await this.withStoreLock(async () => {
					const root = await this.adapter.getRoot();
					if (!root) return;
					const dir = await this.projectDir(scope, projectId, false, root);
					if (dir) {
						try {
							await dir.removeEntry(fileName);
						} catch {
							// Missing entry is already removed.
						}
					}
					const manifest = await this.freshManifestLocked(root);
					const projKey = projectManifestKey(scope, projectId);
					const project = manifest.projects[projKey];
					const existing = project?.entries[fileName];
					if (project && existing) {
						project.bytes = Math.max(0, project.bytes - existing.bytes);
						delete project.entries[fileName];
						await this.saveManifest(root, manifest);
					}
				});
			});
		await this.writeChain;
	}

	/** Remove every hardware-encoded video piece for one project after a runtime hardware failure. */
	async clearHardwareVideoPieces(scope: string, projectId: string): Promise<number> {
		const prefix = `${projectManifestKey(scope, projectId)}/`;
		let removed = 0;
		this.cancelDeferredMatching(
			(item) => item.cacheKey.startsWith(prefix) && item.kind === 'video' && item.hardware === true
		);
		for (const [key, entry] of this.inFlightWrites.entries()) {
			if (key.startsWith(prefix) && entry.kind === 'video' && entry.hardware === true) {
				this.inFlightWrites.delete(key);
				removed++;
			}
		}
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				await this.withStoreLock(async () => {
					const root = await this.adapter.getRoot();
					if (!root) return;
					const manifest = await this.freshManifestLocked(root);
					const projKey = projectManifestKey(scope, projectId);
					const project = manifest.projects[projKey];
					if (!project) return;
					const dir = await this.projectDir(scope, projectId, false, root);
					let dirty = false;
					for (const [fileName, entry] of Object.entries(project.entries)) {
						if (entry.kind !== 'video' || entry.hardware !== true) continue;
						if (dir) {
							try {
								await dir.removeEntry(fileName);
							} catch {
								// Missing entry is already removed.
							}
						}
						project.bytes = Math.max(0, project.bytes - entry.bytes);
						delete project.entries[fileName];
						removed++;
						dirty = true;
					}
					if (dirty) await this.saveManifest(root, manifest);
				});
			});
		await this.writeChain;
		return removed;
	}

	/** Remove all stored pieces for one project in a scope. */
	async clearProject(scope: string, projectId: string): Promise<void> {
		const prefix = `${projectManifestKey(scope, projectId)}/`;
		this.cancelDeferredMatching((item) => item.cacheKey.startsWith(prefix));
		for (const key of this.inFlightWrites.keys()) {
			if (key.startsWith(prefix)) this.inFlightWrites.delete(key);
		}
		for (const key of this.pendingTouches.keys()) {
			if (key.startsWith(prefix)) this.pendingTouches.delete(key);
		}
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				await this.withStoreLock(async () => {
					const root = await this.adapter.getRoot();
					if (!root) return;
					try {
						const scopeDir = await root.getDirectoryHandle(safeName(scope));
						await scopeDir.removeEntry(safeName(projectId), {
							recursive: true
						});
					} catch {
						// Already removed.
					}
					const manifest = await this.freshManifestLocked(root);
					const projKey = projectManifestKey(scope, projectId);
					if (manifest.projects[projKey]) {
						delete manifest.projects[projKey];
						await this.saveManifest(root, manifest);
					}
				});
			});
		await this.writeChain;
	}

	/** Remove all stored pieces for one scope (e.g. one cloud workspace). */
	async clearScope(scope: string): Promise<void> {
		const prefix = `${safeName(scope)}/`;
		this.cancelDeferredMatching((item) => item.cacheKey.startsWith(prefix));
		for (const key of this.inFlightWrites.keys()) {
			if (key.startsWith(prefix)) this.inFlightWrites.delete(key);
		}
		for (const key of this.pendingTouches.keys()) {
			if (key.startsWith(prefix)) this.pendingTouches.delete(key);
		}
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				await this.withStoreLock(async () => {
					const root = await this.adapter.getRoot();
					if (!root) return;
					try {
						await root.removeEntry(safeName(scope), { recursive: true });
					} catch {
						// Already removed.
					}
					const manifest = await this.freshManifestLocked(root);
					let changed = false;
					for (const [key, project] of Object.entries(manifest.projects)) {
						if (project.scope === scope || key.startsWith(prefix)) {
							delete manifest.projects[key];
							changed = true;
						}
					}
					if (changed) await this.saveManifest(root, manifest);
				});
			});
		await this.writeChain;
	}

	/** Remove all cloud workspace caches (used on sign-out), preserving local folder projects. */
	async purgeCloudScopes(): Promise<void> {
		const localPrefix = `${safeName(LOCAL_RENDER_AHEAD_SCOPE)}/`;
		this.cancelDeferredMatching((item) => !item.cacheKey.startsWith(localPrefix));
		for (const key of this.inFlightWrites.keys()) {
			if (!key.startsWith(localPrefix)) this.inFlightWrites.delete(key);
		}
		for (const key of this.pendingTouches.keys()) {
			if (!key.startsWith(localPrefix)) this.pendingTouches.delete(key);
		}
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				await this.withStoreLock(async () => {
					const root = await this.adapter.getRoot(true);
					if (!root) return;
					// A full reconciliation can discard local pieces on a missing or outdated
					// manifest. Leave those checks to the next normal use of the cache.
					const { manifest, versionMatched } = await this.readManifestFromDisk(root);
					this.manifest = versionMatched ? manifest : null;
					if (!versionMatched) this.initPromise = null;
					const cloudScopes = new Set<string>();
					for (const [key, project] of Object.entries(manifest.projects)) {
						if (project.scope !== LOCAL_RENDER_AHEAD_SCOPE && !key.startsWith(localPrefix)) {
							cloudScopes.add(key.slice(0, key.indexOf('/')));
							delete manifest.projects[key];
						}
					}
					// Include cloud directories even when absent from the manifest.
					const iter = root.entries?.();
					if (iter) {
						for await (const [name] of iter) {
							if (name !== safeName(LOCAL_RENDER_AHEAD_SCOPE) && name !== MANIFEST_FILE)
								cloudScopes.add(name);
						}
					}
					if (!versionMatched) cloudScopes.add(MANIFEST_FILE);
					for (const name of cloudScopes) {
						try {
							await root.removeEntry(name, { recursive: true });
						} catch (error) {
							if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error;
						}
					}
					if (versionMatched) await this.saveManifest(root, manifest, true);
				});
			});
		await this.writeChain;
	}

	/** Remove everything under the render-ahead OPFS root (useful for tests and maintenance). */
	async clearAll(): Promise<void> {
		if (this.deferredFlushTimer !== null) {
			clearTimeout(this.deferredFlushTimer);
			this.deferredFlushTimer = null;
		}
		if (this.touchFlushTimer !== null) {
			clearTimeout(this.touchFlushTimer);
			this.touchFlushTimer = null;
		}
		this.cancelDeferredMatching(() => true);
		this.pendingTouches.clear();
		this.inFlightWrites.clear();
		this.runFiles.clear();
		this.exhaustedRuns.clear();
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				await this.withStoreLock(async () => {
					const root = await this.adapter.getRoot();
					if (root) {
						await this.purgeRootEntries(root);
					}
					this.manifest = this.emptyManifest();
					this.initPromise = null;
				});
			});
		await this.writeChain;
	}

	/** Return tracked project stats (for tests and budget verification). */
	async stats(): Promise<{
		totalBytes: number;
		projects: Array<{
			scope: string;
			projectId: string;
			bytes: number;
			lastUsedAt: number;
			count: number;
		}>;
	}> {
		await this.flush();
		const manifest = await this.withStoreLock(async () => {
			const root = await this.adapter.getRoot();
			return root ? this.freshManifestLocked(root) : this.loadManifest();
		});
		const projects = Object.values(manifest.projects).map((p) => ({
			scope: p.scope,
			projectId: p.projectId,
			bytes: p.bytes,
			lastUsedAt: p.lastUsedAt,
			count: Object.keys(p.entries).length
		}));
		return {
			totalBytes: this.totalTrackedBytes(manifest),
			projects
		};
	}

	/** Flush pending manifest/write operations. */
	async flush(): Promise<void> {
		if (this.deferredFlushTimer !== null) {
			clearTimeout(this.deferredFlushTimer);
			this.deferredFlushTimer = null;
		}
		if (this.touchFlushTimer !== null) {
			clearTimeout(this.touchFlushTimer);
			this.touchFlushTimer = null;
		}
		this.enqueueDeferredFlush();
		this.enqueueTouchFlush();
		await this.writeChain.catch(() => undefined);
	}
}

export const renderAheadStore = new RenderAheadPieceStore();

export function clearRenderAheadProject(
	workspaceId: string | null | undefined,
	projectId: string
): Promise<void> {
	return renderAheadStore.clearProject(renderAheadScopeForWorkspace(workspaceId), projectId);
}

export function clearRenderAheadWorkspace(workspaceId: string): Promise<void> {
	return renderAheadStore.clearScope(renderAheadScopeForWorkspace(workspaceId));
}

export function purgeCloudRenderAheadData(): Promise<void> {
	return renderAheadStore.purgeCloudScopes();
}
