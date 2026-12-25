/**
 * Drives WebCodecs VideoEncoder directly and caches validated configs to avoid Mediabunny's
 * per-segment probe, extra muxer copy, and flush delay.
 */
import { canEncodeVideo, getFirstEncodableVideoCodec, type VideoCodec } from 'mediabunny';
import { startProfileSpan } from '#lib/performance/profiling.ts';
import { planarByteLength, VIDEO_COLOR_SPACE } from './planar-picture';
import { emptySegmentTimingStats, type SegmentTimingStats } from './export-timing-report';

/** Matches Mediabunny's AVC level table (ISO/IEC 14496-10). */
const AVC_LEVEL_TABLE = [
	{ maxMacroblocks: 99, maxBitrate: 64_000, level: 0x0a },
	{ maxMacroblocks: 396, maxBitrate: 192_000, level: 0x0b },
	{ maxMacroblocks: 396, maxBitrate: 384_000, level: 0x0c },
	{ maxMacroblocks: 396, maxBitrate: 768_000, level: 0x0d },
	{ maxMacroblocks: 396, maxBitrate: 2_000_000, level: 0x14 },
	{ maxMacroblocks: 792, maxBitrate: 4_000_000, level: 0x15 },
	{ maxMacroblocks: 1620, maxBitrate: 4_000_000, level: 0x16 },
	{ maxMacroblocks: 1620, maxBitrate: 10_000_000, level: 0x1e },
	{ maxMacroblocks: 3600, maxBitrate: 14_000_000, level: 0x1f },
	{ maxMacroblocks: 5120, maxBitrate: 20_000_000, level: 0x20 },
	{ maxMacroblocks: 8192, maxBitrate: 20_000_000, level: 0x28 },
	{ maxMacroblocks: 8192, maxBitrate: 50_000_000, level: 0x29 },
	{ maxMacroblocks: 8704, maxBitrate: 50_000_000, level: 0x2a },
	{ maxMacroblocks: 22080, maxBitrate: 135_000_000, level: 0x32 },
	{ maxMacroblocks: 36864, maxBitrate: 240_000_000, level: 0x33 },
	{ maxMacroblocks: 36864, maxBitrate: 240_000_000, level: 0x34 },
	{ maxMacroblocks: 139264, maxBitrate: 240_000_000, level: 0x3c },
	{ maxMacroblocks: 139264, maxBitrate: 480_000_000, level: 0x3d },
	{ maxMacroblocks: 139264, maxBitrate: 800_000_000, level: 0x3e }
] as const;

const HEVC_LEVEL_TABLE = [
	{ maxPictureSize: 36_864, maxBitrate: 128_000, tier: 'L', level: 30 },
	{ maxPictureSize: 122_880, maxBitrate: 1_500_000, tier: 'L', level: 60 },
	{ maxPictureSize: 245_760, maxBitrate: 3_000_000, tier: 'L', level: 63 },
	{ maxPictureSize: 552_960, maxBitrate: 6_000_000, tier: 'L', level: 90 },
	{ maxPictureSize: 983_040, maxBitrate: 10_000_000, tier: 'L', level: 93 },
	{ maxPictureSize: 2_228_224, maxBitrate: 12_000_000, tier: 'L', level: 120 },
	{ maxPictureSize: 2_228_224, maxBitrate: 30_000_000, tier: 'H', level: 120 },
	{ maxPictureSize: 2_228_224, maxBitrate: 20_000_000, tier: 'L', level: 123 },
	{ maxPictureSize: 2_228_224, maxBitrate: 50_000_000, tier: 'H', level: 123 },
	{ maxPictureSize: 8_912_896, maxBitrate: 25_000_000, tier: 'L', level: 150 },
	{ maxPictureSize: 8_912_896, maxBitrate: 100_000_000, tier: 'H', level: 150 },
	{ maxPictureSize: 8_912_896, maxBitrate: 40_000_000, tier: 'L', level: 153 },
	{ maxPictureSize: 8_912_896, maxBitrate: 160_000_000, tier: 'H', level: 153 },
	{ maxPictureSize: 8_912_896, maxBitrate: 60_000_000, tier: 'L', level: 156 },
	{ maxPictureSize: 8_912_896, maxBitrate: 240_000_000, tier: 'H', level: 156 },
	{ maxPictureSize: 35_651_584, maxBitrate: 60_000_000, tier: 'L', level: 180 },
	{
		maxPictureSize: 35_651_584,
		maxBitrate: 240_000_000,
		tier: 'H',
		level: 180
	},
	{
		maxPictureSize: 35_651_584,
		maxBitrate: 120_000_000,
		tier: 'L',
		level: 183
	},
	{
		maxPictureSize: 35_651_584,
		maxBitrate: 480_000_000,
		tier: 'H',
		level: 183
	},
	{
		maxPictureSize: 35_651_584,
		maxBitrate: 240_000_000,
		tier: 'L',
		level: 186
	},
	{
		maxPictureSize: 35_651_584,
		maxBitrate: 800_000_000,
		tier: 'H',
		level: 186
	}
] as const;

const VP9_LEVEL_TABLE = [
	{ maxPictureSize: 36_864, maxBitrate: 200_000, level: 10 },
	{ maxPictureSize: 73_728, maxBitrate: 800_000, level: 11 },
	{ maxPictureSize: 122_880, maxBitrate: 1_800_000, level: 20 },
	{ maxPictureSize: 245_760, maxBitrate: 3_600_000, level: 21 },
	{ maxPictureSize: 552_960, maxBitrate: 7_200_000, level: 30 },
	{ maxPictureSize: 983_040, maxBitrate: 12_000_000, level: 31 },
	{ maxPictureSize: 2_228_224, maxBitrate: 18_000_000, level: 40 },
	{ maxPictureSize: 2_228_224, maxBitrate: 30_000_000, level: 41 },
	{ maxPictureSize: 8_912_896, maxBitrate: 60_000_000, level: 50 },
	{ maxPictureSize: 8_912_896, maxBitrate: 120_000_000, level: 51 },
	{ maxPictureSize: 8_912_896, maxBitrate: 180_000_000, level: 52 },
	{ maxPictureSize: 35_651_584, maxBitrate: 180_000_000, level: 60 },
	{ maxPictureSize: 35_651_584, maxBitrate: 240_000_000, level: 61 },
	{ maxPictureSize: 35_651_584, maxBitrate: 480_000_000, level: 62 }
] as const;

const AV1_LEVEL_TABLE = [
	{ maxPictureSize: 147_456, maxBitrate: 1_500_000, tier: 'M', level: 0 },
	{ maxPictureSize: 278_784, maxBitrate: 3_000_000, tier: 'M', level: 1 },
	{ maxPictureSize: 665_856, maxBitrate: 6_000_000, tier: 'M', level: 4 },
	{ maxPictureSize: 1_065_024, maxBitrate: 10_000_000, tier: 'M', level: 5 },
	{ maxPictureSize: 2_359_296, maxBitrate: 12_000_000, tier: 'M', level: 8 },
	{ maxPictureSize: 2_359_296, maxBitrate: 30_000_000, tier: 'H', level: 8 },
	{ maxPictureSize: 2_359_296, maxBitrate: 20_000_000, tier: 'M', level: 9 },
	{ maxPictureSize: 2_359_296, maxBitrate: 50_000_000, tier: 'H', level: 9 },
	{ maxPictureSize: 8_912_896, maxBitrate: 30_000_000, tier: 'M', level: 12 },
	{ maxPictureSize: 8_912_896, maxBitrate: 100_000_000, tier: 'H', level: 12 },
	{ maxPictureSize: 8_912_896, maxBitrate: 40_000_000, tier: 'M', level: 13 },
	{ maxPictureSize: 8_912_896, maxBitrate: 160_000_000, tier: 'H', level: 13 },
	{ maxPictureSize: 8_912_896, maxBitrate: 60_000_000, tier: 'M', level: 14 },
	{ maxPictureSize: 8_912_896, maxBitrate: 240_000_000, tier: 'H', level: 14 },
	{ maxPictureSize: 35_651_584, maxBitrate: 60_000_000, tier: 'M', level: 15 },
	{ maxPictureSize: 35_651_584, maxBitrate: 240_000_000, tier: 'H', level: 15 },
	{ maxPictureSize: 35_651_584, maxBitrate: 60_000_000, tier: 'M', level: 16 },
	{ maxPictureSize: 35_651_584, maxBitrate: 240_000_000, tier: 'H', level: 16 },
	{ maxPictureSize: 35_651_584, maxBitrate: 100_000_000, tier: 'M', level: 17 },
	{ maxPictureSize: 35_651_584, maxBitrate: 480_000_000, tier: 'H', level: 17 },
	{ maxPictureSize: 35_651_584, maxBitrate: 160_000_000, tier: 'M', level: 18 },
	{ maxPictureSize: 35_651_584, maxBitrate: 800_000_000, tier: 'H', level: 18 },
	{ maxPictureSize: 35_651_584, maxBitrate: 160_000_000, tier: 'M', level: 19 },
	{ maxPictureSize: 35_651_584, maxBitrate: 800_000_000, tier: 'H', level: 19 }
] as const;

const ENCODER_BACKPRESSURE_LIMIT = 4;

export interface DirectVideoEncoderParams {
	codec: VideoCodec;
	width: number;
	height: number;
	bitrate: number;
	fps?: number;
	hardwareAcceleration?: HardwareAcceleration;
}

export interface ResolvedSegmentEncoder {
	codec: VideoCodec;
	/** Ready for `VideoEncoder.configure()` without re-probing, or null to fall back to Mediabunny. */
	encoderConfig: VideoEncoderConfig | null;
	/** True when `prefer-hardware` is supported for this export configuration. */
	hardware: boolean;
}

export interface DirectVideoPacket {
	data: Uint8Array<ArrayBuffer>;
	type: 'key' | 'delta';
	timestamp: number;
	duration: number;
}

/** Builds the RFC 6381 / WebCodecs codec string matching Mediabunny's encoder selection. */
export function buildDirectVideoCodecString(
	codec: VideoCodec,
	width: number,
	height: number,
	bitrate: number
): string | null {
	const pictureSize = width * height;
	if (codec === 'avc') {
		const macroblocks = Math.ceil(width / 16) * Math.ceil(height / 16);
		const entry =
			AVC_LEVEL_TABLE.find(
				(level) => macroblocks <= level.maxMacroblocks && bitrate <= level.maxBitrate
			) ?? AVC_LEVEL_TABLE[AVC_LEVEL_TABLE.length - 1]!;
		return `avc1.6400${entry.level.toString(16).padStart(2, '0')}`;
	}
	if (codec === 'hevc') {
		const entry =
			HEVC_LEVEL_TABLE.find(
				(level) => pictureSize <= level.maxPictureSize && bitrate <= level.maxBitrate
			) ?? HEVC_LEVEL_TABLE[HEVC_LEVEL_TABLE.length - 1]!;
		return `hev1.1.6.${entry.tier}${entry.level}.B0`;
	}
	if (codec === 'vp8') return 'vp8';
	if (codec === 'vp9') {
		const entry =
			VP9_LEVEL_TABLE.find(
				(level) => pictureSize <= level.maxPictureSize && bitrate <= level.maxBitrate
			) ?? VP9_LEVEL_TABLE[VP9_LEVEL_TABLE.length - 1]!;
		return `vp09.00.${entry.level.toString().padStart(2, '0')}.08`;
	}
	if (codec === 'av1') {
		const entry =
			AV1_LEVEL_TABLE.find(
				(level) => pictureSize <= level.maxPictureSize && bitrate <= level.maxBitrate
			) ?? AV1_LEVEL_TABLE[AV1_LEVEL_TABLE.length - 1]!;
		return `av01.0.${entry.level.toString().padStart(2, '0')}${entry.tier}.08`;
	}
	return null;
}

type ExtendedVideoEncoderConfig = VideoEncoderConfig & {
	hevc?: { format: 'hevc' | 'annexb' };
};

/**
 * Builds the exact WebCodecs `VideoEncoderConfig` matching `VideoSampleSource` with
 * `latencyMode: 'quality'`, or null for codecs/dimensions that need Mediabunny's fallback path.
 */
export function buildDirectVideoEncoderConfig({
	codec,
	width,
	height,
	bitrate,
	fps,
	hardwareAcceleration
}: DirectVideoEncoderParams): VideoEncoderConfig | null {
	if (
		!Number.isInteger(width) ||
		width <= 0 ||
		!Number.isInteger(height) ||
		height <= 0 ||
		!Number.isInteger(bitrate) ||
		bitrate <= 0
	) {
		return null;
	}
	if ((codec === 'avc' || codec === 'hevc') && (width % 2 !== 0 || height % 2 !== 0)) {
		return null;
	}
	const codecString = buildDirectVideoCodecString(codec, width, height, bitrate);
	if (!codecString) return null;
	const config: ExtendedVideoEncoderConfig = {
		codec: codecString,
		width,
		height,
		displayWidth: width,
		displayHeight: height,
		bitrate,
		bitrateMode: 'variable',
		alpha: 'discard',
		latencyMode: 'quality'
	};
	if (fps !== undefined && Number.isFinite(fps) && fps > 0) config.framerate = fps;
	if (hardwareAcceleration) config.hardwareAcceleration = hardwareAcceleration;
	if (codec === 'avc') config.avc = { format: 'avc' };
	else if (codec === 'hevc') config.hevc = { format: 'hevc' };
	return config;
}

/**
 * Ordered WebCodecs `VideoEncoderConfig` candidates that preserve preset quality first
 * (`bitrateMode: 'variable'`, `latencyMode: 'quality'`, accurate framerate, High profile)
 * and fall back cleanly when a hardware driver rejects an optional field or profile.
 */
export function buildDirectVideoEncoderConfigFallbacks(
	params: DirectVideoEncoderParams
): VideoEncoderConfig[] {
	const primary = buildDirectVideoEncoderConfig(params);
	if (!primary) return [];
	const codecStrings = [primary.codec];
	if (params.codec === 'avc' && primary.codec.startsWith('avc1.6400')) {
		const levelHex = primary.codec.slice('avc1.6400'.length);
		codecStrings.push(`avc1.4d40${levelHex}`, `avc1.42e0${levelHex}`);
	}
	const variants: Array<Pick<VideoEncoderConfig, 'bitrateMode' | 'latencyMode'>> = [
		{ bitrateMode: 'variable', latencyMode: 'quality' },
		{ bitrateMode: 'variable' },
		{ bitrateMode: 'constant', latencyMode: 'quality' },
		{}
	];
	const configs: VideoEncoderConfig[] = [];
	for (const codecString of codecStrings) {
		for (const variant of variants) {
			const candidate: VideoEncoderConfig = {
				...primary,
				codec: codecString
			};
			if (variant.bitrateMode) candidate.bitrateMode = variant.bitrateMode;
			else delete candidate.bitrateMode;
			if (variant.latencyMode) candidate.latencyMode = variant.latencyMode;
			else delete candidate.latencyMode;
			configs.push(candidate);
		}
	}
	return configs;
}

/** Resolves the first supported direct `VideoEncoderConfig` from quality-ordered fallbacks. */
export async function resolveSupportedDirectEncoderConfig(
	params: DirectVideoEncoderParams
): Promise<VideoEncoderConfig | null> {
	if (typeof VideoEncoder === 'undefined') return null;
	const candidates = buildDirectVideoEncoderConfigFallbacks(params);
	// Group by codec string so an unsupported profile skips its redundant option variants.
	const byCodec = new Map<string, VideoEncoderConfig[]>();
	for (const candidate of candidates) {
		const group = byCodec.get(candidate.codec);
		if (group) group.push(candidate);
		else byCodec.set(candidate.codec, [candidate]);
	}
	for (const group of byCodec.values()) {
		const primary = group[0]!;
		if (await isDirectVideoConfigSupported(primary)) return primary;
		if (group.length === 1) continue;
		const bare = group.at(-1)!;
		if (!(await isDirectVideoConfigSupported(bare))) continue;
		for (let i = 1; i < group.length - 1; i++) {
			if (await isDirectVideoConfigSupported(group[i]!)) return group[i]!;
		}
		return bare;
	}
	return null;
}

export interface DirectEncoderDescription {
	codec: string;
	description: Uint8Array | null;
}

const configSupportCache = new Map<string, Promise<boolean>>();
const encoderDescriptionCache = new Map<string, Promise<DirectEncoderDescription | null>>();

function configCacheKey(config: VideoEncoderConfig): string {
	return [
		config.codec,
		`${config.width}x${config.height}`,
		config.bitrate ?? 0,
		config.framerate ? Math.round(config.framerate * 100) : 0,
		config.hardwareAcceleration ?? 'no-preference',
		config.bitrateMode ?? '',
		config.latencyMode ?? ''
	].join('|');
}

function isFirefoxBrowser(): boolean {
	return /firefox/i.test(globalThis.navigator?.userAgent ?? '');
}

/** Cached `VideoEncoder.isConfigSupported()` lookup keyed by the full config tuple. */
export function isDirectVideoConfigSupported(config: VideoEncoderConfig): Promise<boolean> {
	if (typeof VideoEncoder === 'undefined') return Promise.resolve(false);
	const key = configCacheKey(config);
	let pending = configSupportCache.get(key);
	if (!pending) {
		pending = VideoEncoder.isConfigSupported(config)
			.then((support) => support.supported === true)
			.catch(() => false);
		configSupportCache.set(key, pending);
	}
	return pending;
}

/**
 * Resolves the output video codec, its reusable `VideoEncoderConfig`, and whether hardware
 * acceleration is available in at most one `isConfigSupported` round per candidate codec.
 */
export async function resolveSegmentEncoder(
	requestedCodec: VideoCodec,
	supportedCodecs: readonly VideoCodec[],
	params: { width: number; height: number; bitrate: number; fps: number }
): Promise<ResolvedSegmentEncoder | null> {
	const { width, height, bitrate, fps } = params;
	if (typeof VideoEncoder === 'undefined' || isFirefoxBrowser()) {
		const codec = (await canEncodeVideo(requestedCodec, {
			width,
			height,
			bitrate
		}))
			? requestedCodec
			: await getFirstEncodableVideoCodec([...supportedCodecs], {
					width,
					height,
					bitrate
				});
		if (!codec) return null;
		const hardware = await canEncodeVideo(codec, {
			width,
			height,
			bitrate,
			hardwareAcceleration: 'prefer-hardware'
		}).catch(() => false);
		const encoderConfig =
			typeof VideoEncoder !== 'undefined'
				? buildDirectVideoEncoderConfig({ codec, width, height, bitrate, fps })
				: null;
		return { codec, encoderConfig, hardware };
	}

	const ordered: VideoCodec[] = [
		requestedCodec,
		...supportedCodecs.filter((candidate) => candidate !== requestedCodec)
	];
	for (const candidate of ordered) {
		const config = buildDirectVideoEncoderConfig({
			codec: candidate,
			width,
			height,
			bitrate,
			fps
		});
		if (!config) {
			if (await canEncodeVideo(candidate, { width, height, bitrate }).catch(() => false)) {
				return { codec: candidate, encoderConfig: null, hardware: false };
			}
			continue;
		}
		// Probing `prefer-hardware` first costs ~0 ms when no hardware encoder exists and avoids
		// spinning up a throwaway software encoder when hardware is available.
		const hardware = await isDirectVideoConfigSupported({
			...config,
			hardwareAcceleration: 'prefer-hardware'
		});
		if (hardware) {
			// Cache the default config as supported too so subsequent checks stay free.
			configSupportCache.set(configCacheKey(config), Promise.resolve(true));
			return { codec: candidate, encoderConfig: config, hardware: true };
		}
		if (await isDirectVideoConfigSupported(config)) {
			return { codec: candidate, encoderConfig: config, hardware: false };
		}
	}
	return null;
}

function copyDescriptionBytes(description: AllowSharedBufferSource | undefined): Uint8Array | null {
	if (!description) return null;
	return ArrayBuffer.isView(description)
		? new Uint8Array(description.buffer, description.byteOffset, description.byteLength).slice()
		: new Uint8Array(description).slice();
}

/**
 * Probes the decoder config (`codec` + `avcC` description bytes) written by this browser's
 * `VideoEncoder` for `config`, caching the result across exports and render-ahead passes.
 */
export function describeDirectEncoderConfig(
	config: VideoEncoderConfig,
	fps: number
): Promise<DirectEncoderDescription | null> {
	if (typeof VideoEncoder === 'undefined') return Promise.resolve(null);
	const key = configCacheKey(config);
	let pending = encoderDescriptionCache.get(key);
	if (!pending) {
		pending = probeEncoderDescription(config, fps).then((result) => {
			if (!result) encoderDescriptionCache.delete(key);
			return result;
		});
		encoderDescriptionCache.set(key, pending);
	}
	return pending.then((entry) =>
		entry
			? { codec: entry.codec, description: entry.description ? entry.description.slice() : null }
			: null
	);
}

/**
 * Probes the decoder description bytes (`avcC`, etc.) written by this browser's `VideoEncoder`
 * for `config`, caching the result across exports so repeated or pre-warmed exports do no work.
 */
export function describeDirectEncoder(
	config: VideoEncoderConfig,
	fps: number
): Promise<Uint8Array | null> {
	return describeDirectEncoderConfig(config, fps).then((entry) => entry?.description ?? null);
}

async function probeEncoderDescription(
	config: VideoEncoderConfig,
	fps: number
): Promise<DirectEncoderDescription | null> {
	let probed: DirectEncoderDescription | null = null;
	let failed = false;
	const encoder = new VideoEncoder({
		output: (_chunk, meta) => {
			if (!probed && meta?.decoderConfig) {
				probed = {
					codec: meta.decoderConfig.codec,
					description: copyDescriptionBytes(meta.decoderConfig.description)
				};
			}
		},
		error: () => {
			failed = true;
		}
	});
	const frame = new VideoFrame(
		new Uint8Array(planarByteLength(config.width, config.height)).fill(128),
		{
			format: 'I420',
			codedWidth: config.width,
			codedHeight: config.height,
			timestamp: 0,
			duration: Math.max(1, Math.round(1_000_000 / fps)),
			colorSpace: VIDEO_COLOR_SPACE
		}
	);
	try {
		encoder.configure(config);
		encoder.encode(frame, { keyFrame: true });
		await encoder.flush();
	} catch {
		failed = true;
	} finally {
		frame.close();
		if (encoder.state !== 'closed') {
			try {
				encoder.close();
			} catch {
				// Ignore secondary close errors after an encoder failure.
			}
		}
	}
	return failed ? null : probed;
}

export interface DirectPacketEncoderOptions {
	fps: number;
	keyFrameSeconds: number;
	startSeconds?: number;
	firstFrame?: number;
	/** Maximum in-flight frames allowed in the encoder queue before applying backpressure. */
	maxInFlight?: number;
	/** True when this encoder session targets hardware acceleration (for timing counters). */
	isHardware?: boolean;
}

export type DirectFrameKind = 'gpu' | 'memory' | 'passthrough';

/**
 * Drives WebCodecs `VideoEncoder` directly for export segments, skipping Mediabunny's
 * per-segment `isConfigSupported()` probe, NullTarget muxer, VideoSample wrapper, double packet
 * copy, and flush delay.
 *
 * Supports both single-segment use (`add` + `finish`) and persistent multi-segment reuse on
 * the same worker (`beginSegment` + `addSegmentFrame` + `flushSegment`), keeping one hardware
 * encoder session open across segments with monotonic synthetic timestamps and configurable
 * in-flight pipelining.
 */
export class DirectPacketEncoder {
	private readonly encoder: VideoEncoder;
	private readonly fps: number;
	private readonly keyFrameSeconds: number;
	private startSeconds: number;
	private firstFrame: number;
	private readonly frameDuration: number;
	private readonly frameDurationUs: number;
	private readonly maxInFlight: number;
	private readonly isHardware: boolean;
	private packets: DirectVideoPacket[] = [];
	private readonly timestampToFrame = new Map<number, number>();
	private nextSyntheticTimestampUs = 0;
	private usingSyntheticTimestamps = false;
	private decoderConfig: VideoDecoderConfig | undefined;
	private lastKeyFrameSlot = -1;
	private error: Error | null = null;
	private dequeueResolve: (() => void) | null = null;
	private closed = false;
	private openedReported = false;
	private segmentStats: SegmentTimingStats = emptySegmentTimingStats();

	constructor(config: VideoEncoderConfig, options: DirectPacketEncoderOptions) {
		this.fps = options.fps;
		this.keyFrameSeconds = options.keyFrameSeconds;
		this.startSeconds = options.startSeconds ?? options.keyFrameSeconds;
		this.firstFrame = options.firstFrame ?? 0;
		this.frameDuration = 1 / options.fps;
		this.frameDurationUs = Math.max(1, Math.round(1_000_000 / options.fps));
		this.maxInFlight = Math.max(1, options.maxInFlight ?? ENCODER_BACKPRESSURE_LIMIT);
		this.isHardware = options.isHardware ?? config.hardwareAcceleration === 'prefer-hardware';

		this.encoder = new VideoEncoder({
			output: (chunk, meta) => {
				if (meta?.decoderConfig) {
					this.decoderConfig = {
						...meta.decoderConfig,
						codedWidth: meta.decoderConfig.codedWidth ?? config.width,
						codedHeight: meta.decoderConfig.codedHeight ?? config.height
					};
				}
				const frame = this.usingSyntheticTimestamps
					? this.timestampToFrame.get(chunk.timestamp)
					: Math.round((chunk.timestamp / 1_000_000 - this.startSeconds) * this.fps);
				if (this.usingSyntheticTimestamps) this.timestampToFrame.delete(chunk.timestamp);
				if (frame === undefined || frame < 0) return;
				const data = new Uint8Array(chunk.byteLength);
				chunk.copyTo(data);
				this.packets.push({
					data,
					type: chunk.type === 'key' ? 'key' : 'delta',
					timestamp: (this.firstFrame + frame) / this.fps,
					duration: this.frameDuration
				});
			},
			error: (err) => {
				this.error ??= err instanceof Error ? err : new Error(String(err));
				this.wakeDequeue();
			}
		});
		this.encoder.addEventListener('dequeue', () => this.wakeDequeue());
		this.encoder.configure(config);
	}

	get isUsable(): boolean {
		return !this.closed && !this.error && this.encoder.state === 'configured';
	}

	private wakeDequeue(): void {
		const resolve = this.dequeueResolve;
		this.dequeueResolve = null;
		resolve?.();
	}

	private async waitForQueueSpace(): Promise<number> {
		if (this.encoder.encodeQueueSize < this.maxInFlight) return 0;
		const finishWait = startProfileSpan('Video encode', 'Queue wait');
		const t0 = performance.now();
		try {
			while (
				this.encoder.encodeQueueSize >= this.maxInFlight &&
				!this.error &&
				!this.closed &&
				this.encoder.state === 'configured'
			) {
				await new Promise<void>((resolve) => {
					this.dequeueResolve = resolve;
				});
			}
		} finally {
			finishWait?.();
		}
		if (this.error) throw this.error;
		return performance.now() - t0;
	}

	/** Prepares this persistent session to encode a new segment (in any timeline order). */
	beginSegment(firstFrame: number): void {
		if (this.error) throw this.error;
		this.usingSyntheticTimestamps = true;
		this.firstFrame = firstFrame;
		this.packets = [];
		this.timestampToFrame.clear();
		this.lastKeyFrameSlot = -1;
		this.segmentStats = emptySegmentTimingStats();
		if (!this.openedReported) {
			this.segmentStats.encoderOpens = 1;
			this.openedReported = true;
		}
	}

	/**
	 * Submits one segment frame using monotonic synthetic timestamps so segments can be
	 * encoded out of order on a reused hardware session. Waits for queue room before
	 * submitting so rendering the current frame overlapped encoding previous frames.
	 */
	async addSegmentFrame(
		picture: VideoFrame | OffscreenCanvas,
		frameOffset: number,
		isFirstSubmitted: boolean,
		kind: DirectFrameKind
	): Promise<void> {
		if (this.error) throw this.error;
		if (kind === 'gpu') this.segmentStats.gpuFrames++;
		else if (kind === 'memory') this.segmentStats.memoryFrames++;
		else this.segmentStats.passthroughFrames++;

		this.segmentStats.encodeWaitMs += await this.waitForQueueSpace();
		if (this.error) throw this.error;

		const timestampUs = this.nextSyntheticTimestampUs;
		this.nextSyntheticTimestampUs += this.frameDurationUs;
		this.timestampToFrame.set(timestampUs, frameOffset);

		const keyFrameSlot =
			frameOffset < 0
				? -1
				: this.keyFrameSeconds === 0
					? -1
					: Math.floor(frameOffset / this.fps / this.keyFrameSeconds);
		const keyFrame =
			isFirstSubmitted ||
			frameOffset === 0 ||
			this.keyFrameSeconds === 0 ||
			(frameOffset > 0 && keyFrameSlot !== this.lastKeyFrameSlot);
		if (frameOffset >= 0) this.lastKeyFrameSlot = keyFrameSlot;

		const frameToEncode =
			picture instanceof VideoFrame &&
			picture.timestamp === timestampUs &&
			picture.duration === this.frameDurationUs
				? picture
				: new VideoFrame(picture, {
						timestamp: timestampUs,
						duration: this.frameDurationUs
					});
		const ownsFrame = frameToEncode !== picture;
		const finishSubmit = startProfileSpan('Video encode', 'Submit frame');
		const tSubmit = performance.now();
		try {
			this.encoder.encode(frameToEncode, { keyFrame });
		} finally {
			this.segmentStats.encodeSubmitMs += performance.now() - tSubmit;
			finishSubmit?.();
			if (ownsFrame) frameToEncode.close();
		}
		if (this.isHardware) this.segmentStats.hwEncodedFrames++;
		else this.segmentStats.swEncodedFrames++;
		if (this.error) throw this.error;
	}

	/** Flushes the current segment without closing the underlying encoder session. */
	async flushSegment(decodeAndComposeMs = 0): Promise<{
		decoderConfig: VideoDecoderConfig;
		packets: DirectVideoPacket[];
		stats: SegmentTimingStats;
	}> {
		if (this.error) throw this.error;
		const finishFlush = startProfileSpan('Video encode', 'Flush');
		const tFlush = performance.now();
		try {
			await this.encoder.flush();
		} catch (error) {
			this.close();
			throw error;
		} finally {
			this.segmentStats.flushMs += performance.now() - tFlush;
			this.segmentStats.encoderFlushes += 1;
			this.segmentStats.decodeAndComposeMs += decodeAndComposeMs;
			finishFlush?.();
		}
		if (this.error) {
			this.close();
			throw this.error;
		}
		if (!this.decoderConfig) {
			this.close();
			throw new Error('The video encoder produced no stream settings.');
		}
		const packets = this.packets;
		const stats = this.segmentStats;
		this.packets = [];
		this.timestampToFrame.clear();
		return { decoderConfig: this.decoderConfig, packets, stats };
	}

	/** Submits one frame (without closing caller-owned `picture`) and waits under backpressure. */
	async add(picture: VideoFrame | OffscreenCanvas, timestampSeconds: number): Promise<void> {
		if (this.error) throw this.error;
		const keyFrameSlot =
			this.keyFrameSeconds === 0 ? -1 : Math.floor(timestampSeconds / this.keyFrameSeconds);
		const keyFrame = this.keyFrameSeconds === 0 || keyFrameSlot !== this.lastKeyFrameSlot;
		this.lastKeyFrameSlot = keyFrameSlot;

		const frame = new VideoFrame(picture, {
			timestamp: Math.trunc(timestampSeconds * 1_000_000),
			duration: this.frameDurationUs
		});
		try {
			this.encoder.encode(frame, { keyFrame });
		} finally {
			frame.close();
		}
		await this.waitForQueueSpace();
	}

	async finish(): Promise<{
		decoderConfig: VideoDecoderConfig;
		packets: DirectVideoPacket[];
	}> {
		if (this.error) throw this.error;
		let packets: DirectVideoPacket[] = [];
		try {
			await this.encoder.flush();
			packets = this.packets;
		} finally {
			this.close();
		}
		if (this.error) throw this.error;
		if (!this.decoderConfig) throw new Error('The video encoder produced no stream settings.');
		return { decoderConfig: this.decoderConfig, packets };
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.wakeDequeue();
		this.packets = [];
		this.timestampToFrame.clear();
		if (this.encoder.state !== 'closed') {
			try {
				this.encoder.close();
			} catch {
				// Ignore close errors after an encoder fault.
			}
		}
	}
}

/** Clears cached probes (for tests). */
export function resetDirectVideoEncoderCachesForTests(): void {
	configSupportCache.clear();
	encoderDescriptionCache.clear();
}
