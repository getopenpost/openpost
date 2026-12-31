/**
 * Bridges the OPFS piece store with video/audio export and preflight readiness inspection.
 *
 * Exports reuse every valid stored piece (rebasing timestamps and applying StreamJoiner slice
 * rewriting when needed), render only missing or incompatible pieces in workers, and persist
 * every freshly rendered piece for subsequent exports.
 */
import { canEncodeVideo, type VideoCodec } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { throwIfAborted } from '@openpost/editor-shared/abort';
import type { Project } from '../../project/types';
import type { AudioEncoder } from '../../media/export-audio';
import { mixDurationSeconds } from '../../audio/bounded-audio-mixer';
import {
	describeDirectEncoderConfig,
	resolveSegmentEncoder
} from '../../media/direct-video-encoder';
import {
	applyExecutionPlanToSettings,
	chooseExportExecutionPlan,
	getCachedHardwareCapabilities,
	inferCompositionBeforeProbe,
	inspectProjectEffects
} from '../../media/hardware-export-probe';
import {
	describeEncoder,
	descriptionBytes,
	joinEncodedSegment,
	sameBytes,
	supportedExportVideoCodecs,
	timelineMixEntries
} from '../../media/render-export';
import {
	encodeSegmentsInWorkers,
	SPLICE_FAILED,
	type EncodedVideoSegment,
	type OpenSegmentWorker,
	type SegmentWorkerLimits,
	type VideoSegment,
	type VideoSegmentEncoder,
	type VideoSegmentJob,
	type VideoSegmentSettings
} from '../../media/render-segments';
import type { SegmentTimingStats } from '../../media/export-timing-report';
import type { SegmentPlanContext } from '../../media/segment-plan';
import { prepareDamageJob, type DamageJob } from '../../media/damage-job';
import { ENCODER_INPUT, prepareSplices } from '../../media/splice-job';
import { encodesFromMemory } from '../../media/video-picture-composer';
import {
	loadProjectBundledTextFonts,
	pageFontFaces,
	type TextFontFace
} from '../../typography/text-fonts.svelte';
import { JOIN_NUMBERS, StreamJoiner } from '../avc/stream-joiner';
import { defaultAudioCodecFor, isVideoContainer, type VideoContainer } from '../container-formats';
import { estimateExportSeconds } from '../export-fixes';
import { exportSpeedFactor } from '../export-speed';
import type { InstantPlan } from '../instant-plan';
import { decoderConfigKey } from '../instant-sources';
import { renderVideoBitrate, type RenderQuality } from '../render-bitrate';
import type { ExportPiece } from '../splice-plan';
import {
	createVideoFingerprintContext,
	fingerprintAudioJob,
	fingerprintVideoSegment,
	stableFontsDescriptor
} from './fingerprint';
import type { ClaimedInFlightPieces, InFlightClaimRequest } from './handoff-types';
import {
	renderAheadStore,
	type DecodedCachedVideoSegment,
	type RenderAheadPieceStore
} from './piece-store';
import { planStableVideoSegments } from './stable-pieces';
import { renderAheadScopeForWorkspace } from './version';

const MIX_AUDIO_BITRATE = 192_000;
const HASH_CHUNK_SIZE = 4;
const HASH_SLICE_BUDGET_MS = 12;
const MAX_COLLECTED_AUDIO_BYTES = 16 * 1024 * 1024; // 16 MiB

function yieldToMainThread(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface PreparedExportPieces {
	segments: VideoSegment[];
	workCosts: number[];
	hashes: string[];
	/** What `createJoinState` gets for each piece. */
	joinNumbers: number[];
	hardware: boolean;
	fromMemory: boolean;
	encoderConfigKey: string | undefined;
	joiner: StreamJoiner | null;
	join: readonly Uint8Array[] | undefined;
	fonts: readonly TextFontFace[];
}

export interface PreparePiecesInput {
	project: Project;
	media: readonly MediaMetadata[];
	settings: VideoSegmentSettings;
	quality: RenderQuality;
	totalFrames: number;
	pieces?: readonly ExportPiece[];
	fonts?: readonly TextFontFace[];
	/** Pre-probed decoder description bytes (e.g. from hardware probe) to skip a redundant probe. */
	encoderDescription?: Uint8Array | null;
}

function encoderProfileId(hardware: boolean, settings: VideoSegmentSettings): string {
	const cfg = settings.encoderConfig;
	return [
		hardware ? 'hw' : 'sw',
		cfg?.codec ?? settings.codec,
		cfg?.bitrateMode ?? 'default',
		cfg?.latencyMode ?? 'default'
	].join(':');
}

/** Plan stable pieces and compute their allow-everything fingerprints for an export or pre-render. */
export async function prepareExportPiecePlan(
	input: PreparePiecesInput
): Promise<PreparedExportPieces> {
	const { project, media, settings, quality, totalFrames } = input;
	const fps = project.metadata.fps;
	const pieces = input.pieces ?? [{ firstFrame: 0, frameCount: totalFrames }];
	if (!input.fonts && globalThis.document) await loadProjectBundledTextFonts(project);
	const fonts = input.fonts ?? (globalThis.document ? pageFontFaces() : []);
	const hardware =
		settings.hardwareEncode !== undefined
			? settings.hardwareEncode
			: await canEncodeVideo(settings.codec, {
					width: settings.width,
					height: settings.height,
					bitrate: settings.bitrate,
					hardwareAcceleration: 'prefer-hardware'
				}).catch(() => false);
	const fromMemory =
		settings.composition !== undefined
			? settings.composition === 'memory'
			: settings.join
				? true
				: settings.hardwareEncode !== undefined
					? !settings.hardwareEncode && settings.width % 2 === 0 && settings.height % 2 === 0
					: await encodesFromMemory(settings).catch(() => true);
	let encoderConfigKey: string | undefined;
	if (input.encoderDescription && settings.encoderConfig) {
		encoderConfigKey = decoderConfigKey({
			codec: settings.encoderConfig.codec,
			description: input.encoderDescription
		});
	} else if (settings.encoderConfig) {
		const described = await describeDirectEncoderConfig(settings.encoderConfig, fps).catch(
			() => null
		);
		encoderConfigKey = described
			? decoderConfigKey({
					codec: described.codec,
					description: described.description ?? undefined
				})
			: undefined;
	}
	const joiner = settings.join ? new StreamJoiner(settings.join) : null;

	const hasTimeline = Boolean(project.timeline?.items?.length);
	const context: SegmentPlanContext | undefined =
		hasTimeline || media.length > 0
			? {
					project,
					media,
					startFrame: settings.startFrame,
					width: settings.width,
					height: settings.height,
					bitrate: settings.bitrate
				}
			: undefined;

	const { segments, workCosts } = planStableVideoSegments(pieces, fps, context);
	if (segments.length > HASH_CHUNK_SIZE) await yieldToMainThread();
	const environment = {
		quality,
		colorHandling: fromMemory ? ('memory-bt709-limited' as const) : ('canvas-gpu' as const),
		hardware,
		encoderProfile: encoderProfileId(hardware, settings),
		encoderConfigKey,
		fonts,
		joinDescription: joiner?.description ?? null
	};

	const fpContext = createVideoFingerprintContext(project, media, settings.burnSubtitles);
	const fontsDescriptor = stableFontsDescriptor(fonts);
	const hashes: string[] = new Array(segments.length);
	let sliceStart = performance.now();
	for (let offset = 0; offset < segments.length; offset += HASH_CHUNK_SIZE) {
		if (offset > 0 && performance.now() - sliceStart >= HASH_SLICE_BUDGET_MS) {
			await yieldToMainThread();
			sliceStart = performance.now();
		}
		const end = Math.min(segments.length, offset + HASH_CHUNK_SIZE);
		const batch: Promise<string>[] = [];
		for (let i = offset; i < end; i++) {
			batch.push(
				fingerprintVideoSegment({
					project,
					media,
					settings,
					segment: segments[i]!,
					environment,
					context: fpContext,
					fontsDescriptor
				})
			);
		}
		const resolved = await Promise.all(batch);
		for (let i = 0; i < resolved.length; i++) {
			hashes[offset + i] = resolved[i]!;
		}
	}

	return {
		segments,
		workCosts,
		hashes,
		joinNumbers: pieceJoinNumbers(hashes),
		hardware,
		fromMemory,
		encoderConfigKey,
		joiner,
		join: settings.join,
		fonts
	};
}

function segmentEndsWithKey(segment: EncodedVideoSegment): boolean {
	return segment.packets.at(-1)?.type === 'key';
}

/** A number near `wanted` that gives other picture ids than the pieces before and after it. */
function joinNumberBeside(wanted: number, before?: number, after?: number): number {
	let number = wanted % JOIN_NUMBERS;
	while (number === before || number === after) number = (number + 1) % JOIN_NUMBERS;
	return number;
}

/**
 * Numbers that follow from what a piece shows, not from its place. A stored piece keeps its number,
 * so an edit that moves it must not make its new neighbours take the same one.
 */
function pieceJoinNumbers(hashes: readonly string[]): number[] {
	const numbers: number[] = [];
	for (const hash of hashes)
		numbers.push(joinNumberBeside(Number.parseInt(hash.slice(-6), 16) || 0, numbers.at(-1)));
	return numbers;
}

function finalizeSegmentForStream(
	decoded: DecodedCachedVideoSegment,
	segment: VideoSegment,
	joiner: StreamJoiner | null,
	join: readonly Uint8Array[] | undefined,
	prevEndedWithKey: boolean,
	prevJoinNumber: number | undefined,
	joinNumber: number
): EncodedVideoSegment | null {
	if (decoded.raw) {
		if (!joiner || !join) return decoded.segment;
		if (!sameBytes(descriptionBytes(decoded.segment.decoderConfig), join[ENCODER_INPUT]!)) {
			return null;
		}
		try {
			return joinEncodedSegment(decoded.segment, joiner, join, joinNumber);
		} catch {
			return null;
		}
	}
	// Already-joined spliced segment: verify it belongs to the exact same StreamJoiner output.
	if (!joiner || !sameBytes(descriptionBytes(decoded.segment.decoderConfig), joiner.description)) {
		return null;
	}
	if (
		prevEndedWithKey &&
		decoded.segment.packets[0]?.type === 'key' &&
		decoded.joinedIndex !== undefined &&
		decoded.joinedIndex % JOIN_NUMBERS === prevJoinNumber
	) {
		return null;
	}
	return decoded.segment;
}

export interface CachedSegmentExecutionPlan {
	settings: VideoSegmentSettings;
	limits: (splices: boolean) => SegmentWorkerLimits;
	workerSettings?: (workerIndex: number) => VideoSegmentSettings;
	encoderDescription?: Uint8Array | null;
	onTiming?: (stats: SegmentTimingStats, totalSegments: number) => void;
}

export interface CachedSegmentEncoderOptions {
	workspaceId?: string;
	quality: RenderQuality;
	limitsFor: (splices: boolean, hardware: boolean) => SegmentWorkerLimits;
	openWorker: OpenSegmentWorker;
	media: () => MediaMetadata[];
	store?: RenderAheadPieceStore;
	onCachedFrames?: (frames: number) => void;
	/** Optional hardware-aware execution planner overriding worker settings and limits. */
	resolveExecution?: (job: VideoSegmentJob) => Promise<CachedSegmentExecutionPlan>;
	/** Optional handoff hook to take over matching in-flight pieces from an active render-ahead pass. */
	claimInFlight?: (wanted: InFlightClaimRequest) => ClaimedInFlightPieces | null;
	/** Called when no in-flight pieces are claimed so any non-matching pass is stopped immediately. */
	onNoClaim?: () => void;
}

/**
 * Wraps worker segment encoding with the OPFS piece store. Ready pieces stream from OPFS without
 * opening workers; missing or corrupt pieces render in parallel workers and are stored on finish.
 */
export function createCachedSegmentEncoder(
	options: CachedSegmentEncoderOptions
): VideoSegmentEncoder {
	const store = options.store ?? renderAheadStore;
	const scope = renderAheadScopeForWorkspace(options.workspaceId);

	return async function* (job: VideoSegmentJob): AsyncGenerator<EncodedVideoSegment> {
		store.beginExportWriteBatch();
		try {
			const media = job.media ?? options.media();
			const execution = options.resolveExecution
				? await options.resolveExecution({ ...job, media })
				: null;
			const activeSettings = execution?.settings ?? job.settings;
			const plan = await prepareExportPiecePlan({
				project: job.project,
				media,
				settings: activeSettings,
				quality: options.quality,
				totalFrames: job.totalFrames,
				pieces: job.pieces,
				encoderDescription: execution?.encoderDescription
			});
			const fps = job.project.metadata.fps;
			const { segments, workCosts, hashes, joinNumbers, joiner, join, encoderConfigKey, hardware } =
				plan;
			const projectId = job.project.id;

			// Check readiness without loading packet payloads into RAM up front.
			const expectedKeyFor = (segment: VideoSegment): string | undefined =>
				segment.splice || segment.damage ? undefined : encoderConfigKey;
			const readyFlags = await store.hasVideoSegments(
				scope,
				projectId,
				segments.map((segment, idx) => ({
					hash: hashes[idx]!,
					expectedEncoderConfigKey: expectedKeyFor(segment)
				}))
			);

			const missingHashSet = new Set<string>();
			for (let i = 0; i < segments.length; i++) {
				if (!readyFlags[i]) missingHashSet.add(hashes[i]!);
			}
			const claimed =
				missingHashSet.size > 0
					? (options.claimInFlight?.({
							scope,
							projectId,
							hashes: missingHashSet,
							encoderConfigKey
						}) ?? null)
					: null;
			if (!claimed) {
				options.onNoClaim?.();
			}

			const claimedByOrigIndex = new Map<number, Promise<EncodedVideoSegment | null>>();
			const missingOrigIndices: number[] = [];
			const missingSegments: VideoSegment[] = [];
			const missingCosts: number[] = [];
			for (let i = 0; i < segments.length; i++) {
				if (readyFlags[i]) continue;
				const hash = hashes[i]!;
				const inFlightPromise = claimed?.pieces.get(hash);
				if (inFlightPromise) {
					claimedByOrigIndex.set(i, inFlightPromise);
					continue;
				}
				missingOrigIndices.push(i);
				missingSegments.push({
					...segments[i]!,
					index: missingSegments.length,
					joinIndex: joinNumbers[i]!
				});
				missingCosts.push(workCosts[i]!);
			}

			const onExportAbort = (): void => {
				claimed?.abortDraining();
			};
			if (claimed) {
				job.signal?.addEventListener('abort', onExportAbort, { once: true });
			}

			let cachedFramesDone = 0;
			let missingFramesDone = 0;
			let reported = 0;
			const reportProgress = (): void => {
				const total = Math.min(job.totalFrames, cachedFramesDone + missingFramesDone);
				if (total > reported) {
					reported = total;
					job.onProgress(reported);
				}
			};

			const runId = crypto.randomUUID();
			const isRawSegment = (segment: VideoSegment, encoded: EncodedVideoSegment): boolean =>
				!encoded.joined && (!segment.splice || encoded.encodedFrames > 0);
			const saveRendered = (
				origIndex: number,
				segment: VideoSegment,
				encoded: EncodedVideoSegment,
				joinNumber: number
			): void => {
				const isRaw = isRawSegment(segment, encoded);
				// Non-blocking save: bounded to 64 MiB pending in RAM inside the piece store and never
				// stalls export completion waiting on OPFS disk flushes.
				void store
					.writeVideoSegment({
						scope,
						projectId,
						hash: hashes[origIndex]!,
						segment: encoded,
						firstFrame: segment.firstFrame,
						frameCount: segment.frameCount,
						fps,
						raw: isRaw,
						kind: segment.splice && encoded.joined ? 'splice' : 'encode',
						joinedIndex: isRaw ? undefined : joinNumber,
						encoderConfigKey: isRaw ? decoderConfigKey(encoded.decoderConfig) : undefined,
						hardware,
						runId
					})
					.catch(() => false);
			};

			let prevEndedWithKey = false;
			let prevJoinNumber: number | undefined;
			const joinNumberFor = (origIndex: number): number =>
				joinNumberBeside(joinNumbers[origIndex]!, prevJoinNumber, joinNumbers[origIndex + 1]);

			const encodeOneFallback = async (
				origIndex: number,
				segment: VideoSegment
			): Promise<EncodedVideoSegment> => {
				let singleFrames = 0;
				const joinNumber = joinNumberFor(origIndex);
				const fallbackSettings = execution?.workerSettings
					? { ...execution.workerSettings(0), deferJoin: true }
					: { ...activeSettings, deferJoin: true };
				const singleJob: VideoSegmentJob = {
					...job,
					media,
					settings: fallbackSettings,
					planned: {
						segments: [{ ...segment, index: 0, joinIndex: joinNumber }],
						workCosts: [workCosts[origIndex]!]
					},
					onTiming: execution?.onTiming,
					onProgress: (done) => {
						const delta = Math.max(0, done - singleFrames);
						singleFrames = done;
						missingFramesDone += delta;
						reportProgress();
					}
				};
				for await (const raw of encodeSegmentsInWorkers(
					singleJob,
					{ total: 1, encoding: 1, hwEncoding: hardware ? 1 : 0 },
					options.openWorker
				)) {
					const remapped: EncodedVideoSegment = { ...raw, index: origIndex };
					saveRendered(origIndex, segment, remapped, joinNumber);
					if (isRawSegment(segment, remapped) && joiner && join) {
						return joinEncodedSegment(remapped, joiner, join, joinNumber);
					}
					return remapped;
				}
				throw new Error('The video encoder produced no segment.');
			};

			// Start worker pool immediately for all unclaimed missing segments so they overlap with
			// OPFS reads and any draining render-ahead workers without oversubscribing the machine.
			let missingGen: AsyncGenerator<EncodedVideoSegment> | null = null;
			let nextMissingPromise: Promise<IteratorResult<EncodedVideoSegment>> | null = null;
			let nextMissingCursor = 0;
			if (missingSegments.length > 0) {
				const hasMissingSplices = missingSegments.some((s) => s.splice !== undefined);
				const fullLimits = execution
					? execution.limits(hasMissingSplices)
					: options.limitsFor(hasMissingSplices, hardware);
				const drainReduction = claimed ? Math.floor(claimed.drainingWorkers / 2) : 0;
				const reducedEncoding =
					drainReduction > 0
						? Math.max(1, fullLimits.encoding - drainReduction)
						: fullLimits.encoding;
				const limits: SegmentWorkerLimits =
					drainReduction > 0
						? {
								total: Math.max(reducedEncoding, fullLimits.total - drainReduction),
								encoding: reducedEncoding,
								hwEncoding:
									fullLimits.hwEncoding !== undefined
										? Math.min(reducedEncoding, fullLimits.hwEncoding)
										: undefined
							}
						: fullLimits;
				const missingWorkerSettings = execution?.workerSettings
					? (workerIndex: number): VideoSegmentSettings => ({
							...execution.workerSettings!(workerIndex),
							deferJoin: true
						})
					: undefined;
				const missingJob: VideoSegmentJob = {
					...job,
					media,
					settings: { ...activeSettings, deferJoin: true },
					planned: { segments: missingSegments, workCosts: missingCosts },
					workerSettings: missingWorkerSettings,
					onTiming: execution?.onTiming,
					onProgress: (done) => {
						missingFramesDone = done;
						reportProgress();
					}
				};
				missingGen = encodeSegmentsInWorkers(missingJob, limits, options.openWorker);
				nextMissingPromise = missingGen.next();
			}

			let streamConfigKey: string | null = null;
			// Keep up to 2 ready OPFS segment reads in flight ahead of the muxer so disk I/O overlaps
			// with MP4 packet writing without buffering the entire video in RAM.
			const READ_AHEAD_WINDOW = 2;
			const prefetched = new Map<number, Promise<DecodedCachedVideoSegment | null>>();
			const schedulePrefetch = (fromIndex: number): void => {
				for (let j = fromIndex; j < segments.length && prefetched.size < READ_AHEAD_WINDOW; j++) {
					if (!readyFlags[j] || prefetched.has(j)) continue;
					const seg = segments[j]!;
					prefetched.set(
						j,
						store.readVideoSegment({
							scope,
							projectId,
							hash: hashes[j]!,
							targetIndex: j,
							targetFirstFrame: seg.firstFrame,
							fps,
							frameCount: seg.frameCount,
							expectedEncoderConfigKey: expectedKeyFor(seg)
						})
					);
				}
			};
			schedulePrefetch(0);

			try {
				for (let origIndex = 0; origIndex < segments.length; origIndex++) {
					throwIfAborted(job.signal, 'Render cancelled');
					const segment = segments[origIndex]!;
					let yielded: EncodedVideoSegment | null = null;
					const joinNumber = joinNumberFor(origIndex);
					let usedJoinNumber = joinNumber;
					/** The new piece as it goes into the stream, or null when its ids would repeat. */
					const placeRendered = (rendered: EncodedVideoSegment): EncodedVideoSegment | null => {
						const planned = joinNumbers[origIndex]!;
						saveRendered(origIndex, segment, rendered, planned);
						if (isRawSegment(segment, rendered))
							return joiner && join
								? joinEncodedSegment(rendered, joiner, join, joinNumber)
								: rendered;
						if (planned === prevJoinNumber && prevEndedWithKey) return null;
						usedJoinNumber = planned;
						return rendered;
					};

					if (readyFlags[origIndex]) {
						const readPromise =
							prefetched.get(origIndex) ??
							store.readVideoSegment({
								scope,
								projectId,
								hash: hashes[origIndex]!,
								targetIndex: origIndex,
								targetFirstFrame: segment.firstFrame,
								fps,
								frameCount: segment.frameCount,
								expectedEncoderConfigKey: expectedKeyFor(segment)
							});
						prefetched.delete(origIndex);
						schedulePrefetch(origIndex + 1);
						const decoded = await readPromise;
						if (decoded) {
							const candidate = finalizeSegmentForStream(
								decoded,
								segment,
								joiner,
								join,
								prevEndedWithKey,
								prevJoinNumber,
								joinNumber
							);
							if (candidate) {
								const cfgKey = decoderConfigKey(candidate.decoderConfig);
								if (streamConfigKey === null || streamConfigKey === cfgKey) {
									yielded = candidate;
									cachedFramesDone += segment.frameCount;
									options.onCachedFrames?.(segment.frameCount);
									reportProgress();
									if (!decoded.raw && decoded.joinedIndex !== undefined)
										usedJoinNumber = decoded.joinedIndex % JOIN_NUMBERS;
								}
							}
						}
						if (!yielded) {
							// Damaged, evicted, or incompatible encoder setup: render fresh right now.
							yielded = await encodeOneFallback(origIndex, segment);
						}
					} else if (claimedByOrigIndex.has(origIndex)) {
						const rawSeg = await claimedByOrigIndex.get(origIndex)!;
						claimedByOrigIndex.delete(origIndex);
						throwIfAborted(job.signal, 'Render cancelled');
						if (rawSeg) {
							const remapped: EncodedVideoSegment = {
								...rawSeg,
								index: origIndex
							};
							yielded = placeRendered(remapped);
							missingFramesDone += segment.frameCount;
							reportProgress();
						}
						yielded ??= await encodeOneFallback(origIndex, segment);
					} else {
						const expectedOrig = missingOrigIndices[nextMissingCursor];
						if (!nextMissingPromise || expectedOrig !== origIndex) {
							throw new Error('Missing segment iterator out of sync.');
						}
						const step = await nextMissingPromise;
						nextMissingCursor += 1;
						nextMissingPromise =
							nextMissingCursor < missingSegments.length && missingGen ? missingGen.next() : null;
						if (step.done) throw new Error('Missing segment worker ended early.');

						const rawSeg: EncodedVideoSegment = {
							...step.value,
							index: origIndex
						};
						yielded = placeRendered(rawSeg) ?? (await encodeOneFallback(origIndex, segment));
					}

					const config = decoderConfigKey(yielded.decoderConfig);
					streamConfigKey ??= config;
					if (streamConfigKey !== config) {
						if (joiner) throw new Error(`${SPLICE_FAILED}encoder-settings-differ`);
						throw new Error('WORKER_RUNTIME_ERROR:encoder-settings-differ');
					}
					prevEndedWithKey = segmentEndsWithKey(yielded);
					prevJoinNumber = usedJoinNumber;
					yield yielded;
				}
			} finally {
				if (claimed) {
					job.signal?.removeEventListener('abort', onExportAbort);
					if (job.signal?.aborted) claimed.abortDraining();
				}
				if (missingGen) {
					await missingGen.return(undefined).catch(() => undefined);
				}
			}
		} finally {
			store.endExportWriteBatch();
		}
	};
}

/** Wraps an audio encoder with the OPFS piece store for exact, instant repeat audio muxing. */
export function createCachedAudioEncoder(options: {
	projectId: string;
	workspaceId?: string;
	media: () => MediaMetadata[];
	inner: AudioEncoder;
	store?: RenderAheadPieceStore;
}): AudioEncoder {
	const store = options.store ?? renderAheadStore;
	const scope = renderAheadScopeForWorkspace(options.workspaceId);

	return async function* (job, signal) {
		store.beginExportWriteBatch();
		try {
			const media = options.media();
			const hash = await fingerprintAudioJob({ job, media });
			const cached = await store.readAudio(scope, options.projectId, hash);
			if (cached && cached.length > 0) {
				for (const part of cached) {
					throwIfAborted(signal, 'Render cancelled');
					yield part;
				}
				return;
			}
			const collected: Array<{
				decoderConfig?: AudioDecoderConfig;
				packets: Array<{
					data: Uint8Array<ArrayBuffer>;
					timestamp: number;
					duration: number;
				}>;
			}> = [];
			let collectedBytes = 0;
			let overflowed = false;
			for await (const part of options.inner(job, signal)) {
				if (!overflowed) {
					let partBytes = 0;
					for (const packet of part.packets) partBytes += packet.data.byteLength;
					if (collectedBytes + partBytes <= MAX_COLLECTED_AUDIO_BYTES) {
						collectedBytes += partBytes;
						collected.push({
							decoderConfig: part.decoderConfig,
							packets: part.packets.map((packet) => ({
								data: packet.data.slice(),
								timestamp: packet.timestamp,
								duration: packet.duration
							}))
						});
					} else {
						overflowed = true;
						collected.length = 0;
					}
				}
				yield part;
			}
			if (!signal?.aborted && !overflowed && collected.length > 0) {
				void store.writeAudio(scope, options.projectId, hash, collected).catch(() => false);
			}
		} finally {
			store.endExportWriteBatch();
		}
	};
}

export interface RenderAheadReadiness {
	totalPieces: number;
	readyPieces: number;
	totalFrames: number;
	readyFrames: number;
	/** 0..1 fraction of video frames already encoded and ready in browser storage. */
	readyFraction: number;
	audioReady: boolean;
	missingFrames: number;
	estimatedRemainingSeconds: number;
}

export interface ReadinessInspectInput {
	project: Project;
	media: readonly MediaMetadata[];
	format: VideoContainer;
	codec?: VideoCodec;
	quality: RenderQuality;
	width: number;
	height: number;
	range: { startFrame: number; endFrame: number };
	subtitleMode: 'none' | 'burn' | 'sidecar' | 'embedded';
	estimatedBytes: number;
	plan?: InstantPlan;
	workspaceId?: string;
	signal?: AbortSignal;
	store?: RenderAheadPieceStore;
}

/**
 * Inspect how much of a planned export is already ready in the OPFS piece store and compute an
 * accurate remaining-work time estimate for the export dialog and `export_preflight`.
 */
export async function inspectRenderAheadReadiness(
	input: ReadinessInspectInput
): Promise<RenderAheadReadiness> {
	const store = input.store ?? renderAheadStore;
	const scope = renderAheadScopeForWorkspace(input.workspaceId);
	const fps = Math.max(1, input.project.metadata.fps);
	const totalFrames = Math.max(0, input.range.endFrame - input.range.startFrame);
	const durationSeconds = totalFrames / fps;

	if (input.plan?.kind === 'instant' || totalFrames === 0) {
		const est =
			exportSpeedFactor('instant') *
			estimateExportSeconds({
				kind: 'instant',
				estimatedBytes: input.estimatedBytes,
				durationSeconds,
				width: input.width,
				height: input.height,
				fps
			});
		return {
			totalPieces: 0,
			readyPieces: 0,
			totalFrames,
			readyFrames: totalFrames,
			readyFraction: 1,
			audioReady: true,
			missingFrames: 0,
			estimatedRemainingSeconds: est
		};
	}

	const mixEntries = timelineMixEntries(
		input.project,
		input.range.startFrame,
		input.range.endFrame
	);
	const hasAudio = mixEntries.length > 0;
	let audioReady = !hasAudio;
	if (hasAudio && isVideoContainer(input.format)) {
		const audioCodec = defaultAudioCodecFor(input.format);
		const audioHash = await fingerprintAudioJob({
			job: {
				entries: mixEntries,
				durationSeconds: mixDurationSeconds(mixEntries),
				codec: audioCodec,
				bitrate: MIX_AUDIO_BITRATE
			},
			media: input.media
		});
		audioReady = await store.hasAudio(scope, input.project.id, audioHash);
	}

	if (input.plan?.kind === 'instant-video') {
		const copySeconds = 0.2 + input.estimatedBytes / 150_000_000;
		const audioSeconds = audioReady ? 0.05 : durationSeconds / 40;
		return {
			totalPieces: 0,
			readyPieces: 0,
			totalFrames,
			readyFrames: totalFrames,
			readyFraction: 1,
			audioReady,
			missingFrames: 0,
			estimatedRemainingSeconds: exportSpeedFactor('instant-video') * (copySeconds + audioSeconds)
		};
	}

	const items = input.project.timeline?.items ?? [];
	const bitrate = renderVideoBitrate({
		quality: input.quality,
		width: input.width,
		height: input.height,
		startFrame: input.range.startFrame,
		endFrame: input.range.endFrame,
		items,
		media: input.media
	});
	const requestedCodec = input.codec ?? (input.format === 'webm' ? 'vp9' : 'avc');
	const supported = supportedExportVideoCodecs(input.format);
	const resolved = await resolveSegmentEncoder(requestedCodec, supported, {
		width: input.width,
		height: input.height,
		bitrate,
		fps
	}).catch(() => null);

	const effectiveCodec = resolved?.codec ?? requestedCodec;
	const resolvedSubtitles =
		input.subtitleMode === 'embedded' && input.format !== 'webm' && input.format !== 'mkv'
			? 'burn'
			: input.subtitleMode;
	let settings: VideoSegmentSettings = {
		format: input.format,
		codec: effectiveCodec,
		bitrate,
		width: input.width,
		height: input.height,
		startFrame: input.range.startFrame,
		burnSubtitles: resolvedSubtitles === 'burn',
		quality: input.quality,
		encoderConfig: resolved?.encoderConfig ?? undefined,
		hardwareEncode: resolved?.hardware
	};

	// Reuse any already-cached hardware probe (without starting one) before splice/damage
	// planning so readiness fingerprints match pass.ts and createCachedSegmentEncoder on GPU,
	// memory-effect, damage, and fallback paths.
	const cores = globalThis.navigator?.hardwareConcurrency ?? 4;
	// SAFETY: Chromium reports deviceMemory; elsewhere it is absent and only cores count.
	const { deviceMemory } = (globalThis.navigator ?? {}) as Navigator & {
		deviceMemory?: number;
	};
	const cachedCaps = await getCachedHardwareCapabilities({
		codec: effectiveCodec,
		width: input.width,
		height: input.height,
		bitrate,
		fps,
		cores,
		memoryGb: deviceMemory
	})?.catch(() => null);
	const videoMedia = input.media.filter((entry) => entry.mimeType.startsWith('video/'));
	const sourcePixels = Math.max(0, ...videoMedia.map((entry) => entry.width * entry.height));
	const effects = inspectProjectEffects(input.project, input.width, input.height);
	let encoderDescription: Uint8Array | null | undefined;
	const applyPlan = (hasSplices: boolean): void => {
		if (cachedCaps) {
			const hwPlan = chooseExportExecutionPlan(cachedCaps, {
				codec: effectiveCodec,
				width: input.width,
				height: input.height,
				fps,
				bitrate,
				totalFrames,
				cores,
				memoryGb: deviceMemory,
				sourcePixels,
				hasSplices,
				hasPlanarEffects: effects.hasPlanarEffects,
				hasCanvasOnlyEffects: effects.hasCanvasOnlyEffects
			});
			settings = applyExecutionPlanToSettings(settings, hwPlan);
			encoderDescription = hwPlan.hwWorkers > 0 ? hwPlan.hwDescription : undefined;
		} else {
			settings = {
				...settings,
				composition: inferCompositionBeforeProbe({
					hardwareEncode: settings.hardwareEncode === true,
					width: input.width,
					height: input.height,
					hasSplices,
					hasPlanarEffects: effects.hasPlanarEffects,
					hasCanvasOnlyEffects: effects.hasCanvasOnlyEffects
				})
			};
		}
	};
	if (cachedCaps) applyPlan(false);

	let described: Promise<Uint8Array | null> | null = null;
	const describe = (): Promise<Uint8Array | null> => (described ??= describeEncoder(settings, fps));
	const splices = await prepareSplices({
		project: input.project,
		media: input.media,
		settings,
		quality: input.quality,
		totalFrames,
		describeEncoder: describe,
		signal: input.signal
	}).catch(() => null);
	const hasSplices = splices?.pieces.some((piece) => piece.splice !== undefined) ?? false;
	applyPlan(hasSplices);

	const plannedJob: DamageJob | null = await prepareDamageJob({
		project: input.project,
		media: input.media,
		settings,
		quality: input.quality,
		totalFrames,
		existing: splices,
		describeEncoder: describe
	}).catch(() => splices);

	const piecePlan = await prepareExportPiecePlan({
		project: input.project,
		media: input.media,
		settings: {
			...settings,
			join: plannedJob?.join,
			partialInput: plannedJob?.partialInput
		},
		quality: input.quality,
		totalFrames,
		pieces: plannedJob?.pieces,
		encoderDescription
	});

	const readyFlags = await store.hasVideoSegments(
		scope,
		input.project.id,
		piecePlan.segments.map((segment, idx) => ({
			hash: piecePlan.hashes[idx]!,
			expectedEncoderConfigKey:
				segment.splice || segment.damage ? undefined : piecePlan.encoderConfigKey
		}))
	);

	let readyPieces = 0;
	let readyFrames = 0;
	for (let i = 0; i < piecePlan.segments.length; i++) {
		if (readyFlags[i]) {
			readyPieces += 1;
			readyFrames += piecePlan.segments[i]!.frameCount;
		}
	}
	const missingFrames = Math.max(0, totalFrames - readyFrames);
	const readyFraction = totalFrames > 0 ? Math.min(1, readyFrames / totalFrames) : 1;

	const estimatedRemainingSeconds = estimateRemainingExportSeconds({
		estimatedBytes: input.estimatedBytes,
		durationSeconds,
		totalFrames,
		missingFrames,
		audioReady,
		width: input.width,
		height: input.height,
		fps
	});

	return {
		totalPieces: piecePlan.segments.length,
		readyPieces,
		totalFrames,
		readyFrames,
		readyFraction,
		audioReady,
		missingFrames,
		estimatedRemainingSeconds
	};
}

/** Estimate seconds remaining for a render export, counting only uncached video and audio work. */
export function estimateRemainingExportSeconds(input: {
	estimatedBytes: number;
	durationSeconds: number;
	totalFrames: number;
	missingFrames: number;
	audioReady: boolean;
	width: number;
	height: number;
	fps: number;
}): number {
	const readyRatio =
		input.totalFrames > 0 ? Math.max(0, 1 - input.missingFrames / input.totalFrames) : 1;
	const joinSeconds = 0.2 + (input.estimatedBytes * readyRatio) / 150_000_000;
	const audioSeconds = input.audioReady ? 0.05 : input.durationSeconds / 40;
	if (input.missingFrames === 0) {
		return joinSeconds + audioSeconds;
	}
	const missingDuration = input.missingFrames / Math.max(1, input.fps);
	const megapixels = Math.max(0.1, (input.width * input.height) / 1_000_000);
	const framesPerSecond = 250 / megapixels;
	const encodeSeconds =
		exportSpeedFactor('render') *
		(0.5 + (missingDuration * Math.max(1, input.fps)) / framesPerSecond);
	return encodeSeconds + joinSeconds + audioSeconds;
}
