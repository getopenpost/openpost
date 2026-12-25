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
	RENDER_AHEAD_MAX_BYTES,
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
const FORMAT_VERSION = 1;
const HEADER_PREFIX_BYTES = 16; // magic(4) + formatVersion(4) + headerLen(4) + crc32(4)
const MANIFEST_FILE = 'manifest.json';

export interface StoredVideoSegmentHeader {
	rendererVersion: number;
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
	rendererVersion: number;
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
	projects: Record<string, ManifestProject>;
}

export interface PieceStoreFileHandle {
	getFile(): Promise<{
		size: number;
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
	getRoot(): Promise<PieceStoreDirectoryHandle | null>;
	estimateQuota(): Promise<{ usage: number; quota: number } | null>;
	now(): number;
}

const defaultAdapter: PieceStoreStorageAdapter = {
	async getRoot() {
		try {
			const storage = globalThis.navigator?.storage;
			if (!storage?.getDirectory) return null;
			const root = await storage.getDirectory();
			return await root.getDirectoryHandle(RENDER_AHEAD_OPFS_ROOT, { create: true });
		} catch {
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
	now: () => Date.now()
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
	expectedRendererVersion = RENDER_AHEAD_VERSION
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
	rendererVersion = RENDER_AHEAD_VERSION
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
	const header: StoredAudioHeader = { rendererVersion, parts: headerParts };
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
	expectedRendererVersion = RENDER_AHEAD_VERSION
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

export class RenderAheadPieceStore {
	private manifest: StoreManifest | null = null;
	private manifestLoad: Promise<StoreManifest> | null = null;
	private writeChain: Promise<void> = Promise.resolve();

	constructor(private readonly adapter: PieceStoreStorageAdapter = defaultAdapter) {}

	private async loadManifest(): Promise<StoreManifest> {
		if (this.manifest) return this.manifest;
		if (!this.manifestLoad) {
			this.manifestLoad = this.readManifestFromDisk().then((loaded) => {
				this.manifest = loaded;
				return loaded;
			});
		}
		return this.manifestLoad;
	}

	private async readManifestFromDisk(): Promise<StoreManifest> {
		const root = await this.adapter.getRoot();
		if (!root) return { version: FORMAT_VERSION, projects: {} };
		try {
			const handle = await root.getFileHandle(MANIFEST_FILE);
			const file = await handle.getFile();
			// SAFETY: Manifest version and projects object are checked before returning.
			const parsed = JSON.parse(await file.text()) as StoreManifest;
			if (
				parsed &&
				parsed.version === FORMAT_VERSION &&
				parsed.projects &&
				typeof parsed.projects === 'object'
			) {
				return parsed;
			}
		} catch {
			// Fresh or corrupt manifest: rebuild empty index.
		}
		return { version: FORMAT_VERSION, projects: {} };
	}

	private async saveManifest(manifest: StoreManifest): Promise<void> {
		const root = await this.adapter.getRoot();
		if (!root) return;
		try {
			const handle = await root.getFileHandle(MANIFEST_FILE, { create: true });
			const writable = await handle.createWritable();
			await writable.write(JSON.stringify(manifest));
			await writable.close();
		} catch {
			// Quota or unavailable OPFS must never fail an export.
		}
	}

	private async projectDir(
		scope: string,
		projectId: string,
		create: boolean
	): Promise<PieceStoreDirectoryHandle | null> {
		const root = await this.adapter.getRoot();
		if (!root) return null;
		try {
			const scopeDir = await root.getDirectoryHandle(safeName(scope), { create });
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

	/** Compute the storage budget: smaller of 4 GiB and 10% of available quota. */
	async budgetBytes(): Promise<number> {
		const estimate = await this.adapter.estimateQuota();
		if (!estimate) return RENDER_AHEAD_MAX_BYTES;
		const manifest = await this.loadManifest();
		const tracked = this.totalTrackedBytes(manifest);
		const freeBeforeCache = Math.max(0, estimate.quota - estimate.usage) + tracked;
		return Math.min(RENDER_AHEAD_MAX_BYTES, Math.floor(freeBeforeCache * RENDER_AHEAD_QUOTA_SHARE));
	}

	/** Check whether a video piece exists and matches the expected renderer/encoder setup without reading its packets. */
	async hasVideoSegment(
		scope: string,
		projectId: string,
		hash: string,
		expectedEncoderConfigKey?: string
	): Promise<boolean> {
		const manifest = await this.loadManifest();
		const projKey = projectManifestKey(scope, projectId);
		const fileName = videoFileName(hash);
		const entry = manifest.projects[projKey]?.entries[fileName];
		if (entry) {
			if (entry.rendererVersion !== RENDER_AHEAD_VERSION) return false;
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

	/** Check whether a cached audio mix exists without reading its packets. */
	async hasAudio(scope: string, projectId: string, hash: string): Promise<boolean> {
		const dir = await this.projectDir(scope, projectId, false);
		if (!dir) return false;
		try {
			const file = await (await dir.getFileHandle(audioFileName(hash))).getFile();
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
		const dir = await this.projectDir(scope, projectId, false);
		if (!dir) return null;
		const fileName = videoFileName(hash);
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
			RENDER_AHEAD_VERSION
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

	/** Persist an encoded or spliced video segment, enforcing the storage budget (oldest projects first). */
	async writeVideoSegment(input: {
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
	}): Promise<boolean> {
		const bytes = encodeVideoSegmentBinary({
			segment: input.segment,
			firstFrame: input.firstFrame,
			frameCount: input.frameCount,
			fps: input.fps,
			raw: input.raw,
			kind: input.kind,
			joinedIndex: input.joinedIndex,
			encoderConfigKey: input.encoderConfigKey
		});
		const fileName = videoFileName(input.hash);
		const encoderKey = input.encoderConfigKey ?? decoderConfigKey(input.segment.decoderConfig);
		return this.writeBytes(input.scope, input.projectId, fileName, bytes, 'video', encoderKey);
	}

	/** Read and validate a cached encoded audio mix, returning null (and purging) if missing or corrupt. */
	async readAudio(
		scope: string,
		projectId: string,
		hash: string
	): Promise<EncodedAudioPart[] | null> {
		const dir = await this.projectDir(scope, projectId, false);
		if (!dir) return null;
		const fileName = audioFileName(hash);
		let bytes: Uint8Array;
		try {
			const handle = await dir.getFileHandle(fileName);
			const file = await handle.getFile();
			bytes = new Uint8Array(await file.arrayBuffer());
		} catch {
			return null;
		}
		const decoded = decodeAudioPartsBinary(bytes, RENDER_AHEAD_VERSION);
		if (!decoded) {
			await this.removeEntry(scope, projectId, fileName);
			return null;
		}
		this.touch(scope, projectId, fileName, bytes.byteLength, 'audio');
		return decoded;
	}

	/** Persist encoded audio parts, enforcing the storage budget. */
	async writeAudio(
		scope: string,
		projectId: string,
		hash: string,
		parts: readonly EncodedAudioPart[]
	): Promise<boolean> {
		const bytes = encodeAudioPartsBinary(parts, RENDER_AHEAD_VERSION);
		return this.writeBytes(scope, projectId, audioFileName(hash), bytes, 'audio');
	}

	private writeBytes(
		scope: string,
		projectId: string,
		fileName: string,
		bytes: Uint8Array<ArrayBuffer>,
		kind: 'video' | 'audio',
		encoderConfigKey?: string
	): Promise<boolean> {
		let written = false;
		const next = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				const budget = await this.budgetBytes();
				if (bytes.byteLength > budget || budget <= 0) return;
				const manifest = await this.loadManifest();
				const projKey = projectManifestKey(scope, projectId);
				await this.enforceBudgetLocked(manifest, projKey, bytes.byteLength, budget);
				const dir = await this.projectDir(scope, projectId, true);
				if (!dir) return;
				try {
					const handle = await dir.getFileHandle(fileName, { create: true });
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
				project.entries[fileName] = {
					bytes: bytes.byteLength,
					lastUsedAt: now,
					kind,
					encoderConfigKey,
					rendererVersion: RENDER_AHEAD_VERSION
				};
				project.bytes += bytes.byteLength;
				project.lastUsedAt = now;
				await this.saveManifest(manifest);
				written = true;
			});
		this.writeChain = next.then(() => undefined);
		return next.then(() => written);
	}

	/** Evict oldest other projects first, then oldest entries in the current project, until under budget. */
	private async enforceBudgetLocked(
		manifest: StoreManifest,
		activeProjectKey: string,
		incomingBytes: number,
		budget: number
	): Promise<void> {
		let total = this.totalTrackedBytes(manifest);
		if (total + incomingBytes <= budget) return;

		const root = await this.adapter.getRoot();
		const others = Object.entries(manifest.projects)
			.filter(([key]) => key !== activeProjectKey)
			.sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);

		for (const [key, project] of others) {
			if (total + incomingBytes <= budget) break;
			if (root) {
				try {
					const scopeDir = await root.getDirectoryHandle(safeName(project.scope));
					await scopeDir.removeEntry(safeName(project.projectId), { recursive: true });
				} catch {
					// Already gone.
				}
			}
			total = Math.max(0, total - project.bytes);
			delete manifest.projects[key];
		}

		if (total + incomingBytes <= budget) return;
		const active = manifest.projects[activeProjectKey];
		if (!active) return;
		const dir = await this.projectDir(active.scope, active.projectId, false);
		const entries = Object.entries(active.entries).sort(
			(a, b) => a[1].lastUsedAt - b[1].lastUsedAt
		);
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
		}
	}

	private touch(
		scope: string,
		projectId: string,
		fileName: string,
		bytes: number,
		kind: 'video' | 'audio',
		encoderConfigKey?: string
	): void {
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				const manifest = await this.loadManifest();
				const projKey = projectManifestKey(scope, projectId);
				const now = this.adapter.now();
				const project = (manifest.projects[projKey] ??= {
					scope,
					projectId,
					lastUsedAt: now,
					bytes: 0,
					entries: {}
				});
				const prev = project.entries[fileName];
				if (!prev) {
					project.entries[fileName] = {
						bytes,
						lastUsedAt: now,
						kind,
						encoderConfigKey,
						rendererVersion: RENDER_AHEAD_VERSION
					};
					project.bytes += bytes;
				} else {
					prev.lastUsedAt = now;
				}
				project.lastUsedAt = now;
				await this.saveManifest(manifest);
			});
	}

	private async removeEntry(scope: string, projectId: string, fileName: string): Promise<void> {
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				const dir = await this.projectDir(scope, projectId, false);
				if (dir) {
					try {
						await dir.removeEntry(fileName);
					} catch {
						// Missing entry is already removed.
					}
				}
				const manifest = await this.loadManifest();
				const projKey = projectManifestKey(scope, projectId);
				const project = manifest.projects[projKey];
				const existing = project?.entries[fileName];
				if (project && existing) {
					project.bytes = Math.max(0, project.bytes - existing.bytes);
					delete project.entries[fileName];
					await this.saveManifest(manifest);
				}
			});
		await this.writeChain;
	}

	/** Remove all stored pieces for one project in a scope. */
	async clearProject(scope: string, projectId: string): Promise<void> {
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				const root = await this.adapter.getRoot();
				if (root) {
					try {
						const scopeDir = await root.getDirectoryHandle(safeName(scope));
						await scopeDir.removeEntry(safeName(projectId), { recursive: true });
					} catch {
						// Already removed.
					}
				}
				const manifest = await this.loadManifest();
				const projKey = projectManifestKey(scope, projectId);
				if (manifest.projects[projKey]) {
					delete manifest.projects[projKey];
					await this.saveManifest(manifest);
				}
			});
		await this.writeChain;
	}

	/** Remove all stored pieces for one scope (e.g. one cloud workspace). */
	async clearScope(scope: string): Promise<void> {
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				const root = await this.adapter.getRoot();
				if (root) {
					try {
						await root.removeEntry(safeName(scope), { recursive: true });
					} catch {
						// Already removed.
					}
				}
				const manifest = await this.loadManifest();
				let changed = false;
				for (const [key, project] of Object.entries(manifest.projects)) {
					if (project.scope === scope) {
						delete manifest.projects[key];
						changed = true;
					}
				}
				if (changed) await this.saveManifest(manifest);
			});
		await this.writeChain;
	}

	/** Remove all cloud workspace caches (used on sign-out), preserving local folder projects. */
	async purgeCloudScopes(): Promise<void> {
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				const root = await this.adapter.getRoot();
				const manifest = await this.loadManifest();
				const cloudScopes = new Set<string>();
				for (const [key, project] of Object.entries(manifest.projects)) {
					if (project.scope !== LOCAL_RENDER_AHEAD_SCOPE) {
						cloudScopes.add(project.scope);
						delete manifest.projects[key];
					}
				}
				if (root) {
					// Also remove any cloud_* scope directory even if absent from manifest.
					try {
						// SAFETY: Chromium OPFS directory handles implement async iterable `entries()`.
						const iter = (
							root as FileSystemDirectoryHandle & {
								entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
							}
						).entries?.();
						if (iter) {
							for await (const [name] of iter) {
								if (name !== safeName(LOCAL_RENDER_AHEAD_SCOPE) && name !== MANIFEST_FILE) {
									cloudScopes.add(name);
								}
							}
						}
					} catch {
						// Fall back to manifest scopes.
					}
					for (const scope of cloudScopes) {
						try {
							await root.removeEntry(safeName(scope), { recursive: true });
						} catch {
							// Already removed.
						}
					}
				}
				await this.saveManifest(manifest);
			});
		await this.writeChain;
	}

	/** Remove everything under the render-ahead OPFS root (useful for tests and maintenance). */
	async clearAll(): Promise<void> {
		this.writeChain = this.writeChain
			.catch(() => undefined)
			.then(async () => {
				const root = await this.adapter.getRoot();
				if (root) {
					try {
						// SAFETY: Chromium OPFS directory handles implement async iterable `entries()`.
						const iter = (
							root as FileSystemDirectoryHandle & {
								entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
							}
						).entries?.();
						if (iter) {
							for await (const [name] of iter) {
								await root.removeEntry(name, { recursive: true }).catch(() => undefined);
							}
						}
					} catch {
						// Ignore cleanup errors.
					}
				}
				this.manifest = { version: FORMAT_VERSION, projects: {} };
				this.manifestLoad = null;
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
		await this.writeChain.catch(() => undefined);
		const manifest = await this.loadManifest();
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
