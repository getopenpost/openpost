/**
 * Multi-track rendered export: flattens every visible/audible timeline item
 * into one composed video file.
 *
 * Ported from FreeCut (MIT) - features/export/utils/canvas-render-orchestrator.ts,
 * client-renderer.ts, and canvas-audio.ts - retargeted to OpenPost's
 * TimelineItem model with a worker-safe render loop, optional parallel segment
 * encoding, persistent chunked audio DSP, and OPFS-backed output streaming.
 */

import { startProfileSpan } from '#lib/performance/profiling.ts';
import {
	ALL_FORMATS,
	AdtsOutputFormat,
	BlobSource,
	EncodedAudioPacketSource,
	EncodedPacket,
	EncodedVideoPacketSource,
	NullTarget,
	Input,
	type InputVideoTrack,
	MkvOutputFormat,
	MovOutputFormat,
	Mp3OutputFormat,
	Mp4OutputFormat,
	Output,
	type OutputFormat,
	type VideoCodec,
	TextSubtitleSource,
	VideoSample,
	VideoSampleSource,
	type VideoEncodingConfig,
	WavOutputFormat,
	WebMOutputFormat
} from 'mediabunny';
import type { Project, TimelineItem } from '../project/types';
import { mediaPool } from './pool.svelte';
import { resolveMediaBlob } from './resolve-media-blob';
import {
	resolveAnimatedItemAt,
	type AnimatedItemMotionContext
} from '../timeline/animated-properties';
import { scaleItemForCanvas } from './render-geometry';
import { hasVariableSpeed } from '../timeline/source-time-map';
import { demoFrame, frameOf } from '../demo/demo-frame.ts';
import { evaluateMotionFrame, motionFrameOf } from '../motion/frame-state';
import { ItemRasterizer } from './item-rasterizer';
import { ActiveItemsIndex } from './active-items-index';
import { animatedFrameIndexForItem, isAnimatedImageMedia } from './animated-image-plan';
import { animatedImageCache } from './animated-image-client';
import type { AnimatedImageLease } from './animated-image-client';
import {
	CanvasStackCompositor,
	itemOpacity,
	type StackLayerSource,
	type StackTransitionParticipant
} from './canvas-stack-compositor';
import { GpuCanvasRing } from './gpu-canvas-ring';
import { visualClipFadeOpacityAtFrame } from './clip-fades';
import {
	collectAdjustmentLayers,
	effectsForItemAtFrame,
	sequenceColorGradeEffectsAtFrame,
	type AdjustmentLayerScope
} from '../effects/adjustment-layers';
import { exportCaptionFile } from '../transcript/caption-files';
import {
	frameToSourceSeconds,
	unboundedSourceSeconds,
	SAME_TIME,
	applyMixEntryGain,
	isVisibleAtFrame,
	masterBusGain,
	projectOutputDurationFrames,
	paintOrder,
	planNestedMixdown,
	sliceMixEntries,
	transitionBlendsAtFrame,
	prepareTransitionBlends,
	type PreparedTransition,
	type MixEntry,
	type TransitionBlend
} from './render-plan';
import {
	buildShapeMaskTrackIndex,
	shapeMasksForTrack,
	type ShapeMaskTrackIndex
} from '../shapes/masks';
import { mapTimelineFrameToLottieFrame } from '../lottie/frame-map';
import type { LottieFrameProvider } from '../lottie/frame-provider';
import {
	lottieRenderSignature,
	resolveLottieRenderSpec,
	type LottieRenderSpec
} from '../lottie/render-spec';
import { type RenderedExportArtifact, type RenderExportResult } from './persist-rendered-export';
export type { RenderedExportArtifact, RenderExportResult };
import type { InstantPlan } from '../export/instant-plan';
import { copyPackets, PacketCopyError, type PacketCopySource } from '../export/packet-copy';
import { renderVideoBitrate } from '../export/render-bitrate';
import { createOutputFormat, defaultAudioCodecFor } from '../export/container-formats';
import { applyCompositionControlOverrides } from '../sequences/composition-controls';
import { encodeMixedAudio, writeAudioParts, type AudioEncoder } from './export-audio';
import { createExportTarget } from './export-target';
import { ensureProResDecoderForCodec } from './prores-decoder';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import { mixDurationSeconds } from '../audio/bounded-audio-mixer';
import { RenderDisposalGate } from './render-disposal';
import {
	encodesFromMemory,
	projectCanBypassCanvas,
	untouchedVideoFrame,
	VideoPictureComposer,
	type IncrementalComposeOptions,
	type IncrementalPicture,
	type PictureLayer,
	type PictureLayerSource,
	type PictureStep
} from './video-picture-composer';
import { hidesPicture } from './planar-placement';
import { solidRectangleShapeColour } from './planar-fast-paths';
import { ResilientVideoFrameDecoder } from './render-video-decoder';
import { createBoundedVideoSampleSink } from './direct-video-decoder';
import { isAbortError } from '@openpost/editor-shared/abort';
import { loadTextFonts } from '../typography/text-fonts.svelte';
import { planarByteLength, VIDEO_COLOR_SPACE, type PicturePatch } from './planar-picture';
import { createJoinState, StreamJoiner } from '../export/avc/stream-joiner';
import { blockSource } from './block-source';
import { prepareDamageJob, type DamageJob } from './damage-job';
import type { DamageSegmentEncoder, FrameStepKey } from './damage-segment';
import { ENCODER_INPUT, joinedDecoderConfig, prepareSplices } from './splice-job';
import type { SegmentSplicer, SpliceSourceReader } from './splice-segment';
import type { SpliceStretch } from '../export/splice-plan';
import { deepEqualValues, sameResolvedItem, type DamageMode } from '../export/static-plan';
import {
	KEY_FRAME_SECONDS,
	SPLICE_FAILED,
	SPLICE_FALLBACK_TO_ENCODER,
	type EncodedVideoSegment,
	type VideoSegment,
	type VideoSegmentEncoder,
	type VideoSegmentJob,
	type VideoSegmentSettings
} from './render-segments';
import {
	describeDirectEncoder,
	DirectPacketEncoder,
	resolveSegmentEncoder,
	type DirectFrameKind
} from './direct-video-encoder';
import { emptySegmentTimingStats } from './export-timing-report';
import {
	applyExecutionPlanToSettings,
	chooseExportExecutionPlan,
	getCachedHardwareCapabilities,
	inferCompositionBeforeProbe,
	inspectProjectEffects,
	markHardwareEncoderFailed,
	resolveSupportedEncoderConfig,
	seedProvisionalHardwareFromDescribe
} from './hardware-export-probe';

export interface RenderExportProgress {
	phase: 'preparing' | 'mixing' | 'rendering' | 'encoding' | 'finalizing' | 'uploading';
	framesDone: number;
	totalFrames: number;
	progress: number;
}

export interface RenderExportOptions {
	format?: 'webm' | 'mp4' | 'mov' | 'mkv';
	codec?: VideoCodec;
	quality?: 'draft' | 'standard' | 'high';
	width?: number;
	height?: number;
	range?: { startFrame: number; endFrame: number };
	burnSubtitles?: boolean;
	subtitleMode?: 'none' | 'burn' | 'sidecar' | 'embedded';
	/** The preflight's plan. Instant plans copy packets; render plans and fallbacks render. */
	plan?: InstantPlan;
	/** Composes and encodes the video elsewhere. Without it this thread does. */
	encodeSegments?: VideoSegmentEncoder;
	/** Set to false to encode every frame, also those that could keep the source's pictures. */
	copyPictures?: boolean;
	/** Set to false to bypass the render-ahead OPFS piece store (e.g. for reference comparisons). */
	usePieceStore?: boolean;
	/** Workspace id scoping the render-ahead piece store (empty/undefined means local folder project). */
	storageWorkspaceId?: string;
	/** Mixes and encodes the sound elsewhere. Without it this thread does. */
	encodeAudio?: AudioEncoder;
	/** Write into this project's exports folder instead of a temporary file. */
	projectId?: string;
	/** Sequence id and authored revision recorded in the export receipt time map. */
	sequenceId?: string;
	revision?: string;
	signal?: AbortSignal;
	onProgress?: (progress: RenderExportProgress) => void;
	/** Optional callback invoked with container finalize duration in milliseconds. */
	onFinalizeTiming?: (finalizeMs: number) => void;
}

export interface AudioExportOptions {
	format: 'mp3' | 'aac' | 'wav';
	range?: { startFrame: number; endFrame: number };
	plan?: InstantPlan;
	/** Mixes and encodes the sound elsewhere. Without it this thread does. */
	encodeAudio?: AudioEncoder;
	/** Write into this project's exports folder instead of a temporary file. */
	projectId?: string;
	sequenceId?: string;
	revision?: string;
	signal?: AbortSignal;
	onProgress?: (progress: RenderExportProgress) => void;
	/** Optional callback invoked with container finalize duration in milliseconds. */
	onFinalizeTiming?: (finalizeMs: number) => void;
}

const MIX_AUDIO_BITRATE = 192_000;

function report(
	options: Pick<RenderExportOptions, 'onProgress'>,
	phase: RenderExportProgress['phase'],
	framesDone: number,
	totalFrames: number
): void {
	options.onProgress?.({
		phase,
		framesDone,
		totalFrames,
		progress: totalFrames > 0 ? framesDone / totalFrames : 0
	});
}

function entriesWithAudioSources(entries: MixEntry[]): MixEntry[] {
	return entries.filter((entry) => {
		const media = mediaPool.get(entry.mediaId);
		if (!media) return true;
		return (
			media.audioCodecSupported !== false &&
			(Boolean(media.audioCodec) || media.tags.includes('audio'))
		);
	});
}

export interface TimelineFrameRenderOptions {
	width?: number;
	height?: number;
	burnSubtitles?: boolean;
	backgroundColor?: string | null;
	/** Nothing reads the canvas's transparency, which makes every copy of it cheaper. */
	opaque?: boolean;
	/** Number of rotating GPU canvas buffers for async hardware encoding. */
	gpuRingSlots?: number;
	/** Preferred WebCodecs decoder acceleration mode. */
	decoderHardwareAcceleration?: HardwareAcceleration;
	/** Return native full-size decoded VideoFrames directly on the GPU export path. */
	directGpuFrame?: boolean;
}

const MAX_GPU_RASTER_CACHE = 16;

/** The layer with a frame the canvas can draw. */
async function drawable(layer: PictureLayer): Promise<PictureLayer> {
	const source = layer.source?.drawable;
	return source ? { ...layer, source: await source() } : layer;
}

/** Build a frame-equality snapshot from resolved steps, or null when the frame cannot repeat. */
function frameStepKey(
	steps: readonly PictureStep[],
	background: string | null,
	outputEffects: TimelineItem['effects']
): FrameStepKey | null {
	const layers: FrameStepKey['layers'] = [];
	for (const step of steps) {
		if ('transition' in step) return null;
		const { item, source, alpha, masks } = step;
		if (item.type === 'composition' || item.type === 'lottie') return null;
		if (
			item.type === 'background' &&
			item.background?.kind !== 'mesh-gradient' &&
			item.background?.kind !== 'pattern'
		) {
			return null;
		}
		layers.push({
			id: item.id,
			source: source?.source ?? null,
			revision: source?.revision,
			alpha,
			item,
			demoFrame: frameOf(item),
			motionFrame: motionFrameOf(item),
			turns: source?.turns,
			solidColor: source?.solidColor,
			width: source?.width,
			height: source?.height,
			masks
		});
	}
	return {
		background,
		outputEffects: outputEffects?.length ? outputEffects : undefined,
		layers
	};
}

function sameFrameStepKey(a: FrameStepKey, b: FrameStepKey): boolean {
	if (
		a.background !== b.background ||
		a.layers.length !== b.layers.length ||
		!deepEqualValues(a.outputEffects, b.outputEffects)
	) {
		return false;
	}
	for (let i = 0; i < a.layers.length; i++) {
		const la = a.layers[i]!;
		const lb = b.layers[i]!;
		if (
			la.id !== lb.id ||
			la.source !== lb.source ||
			la.revision !== lb.revision ||
			la.alpha !== lb.alpha ||
			la.turns !== lb.turns ||
			la.solidColor !== lb.solidColor ||
			la.width !== lb.width ||
			la.height !== lb.height ||
			!sameResolvedItem(la.item, lb.item) ||
			!deepEqualValues(la.demoFrame, lb.demoFrame) ||
			!deepEqualValues(la.motionFrame, lb.motionFrame) ||
			!deepEqualValues(la.masks, lb.masks)
		) {
			return false;
		}
	}
	return true;
}

/** Shared full-resolution compositor used by export and still-frame capture. */
export class TimelineFrameRenderer {
	readonly canvas: OffscreenCanvas;
	private readonly compositionCanvas: OffscreenCanvas;
	private readonly width: number;
	private readonly height: number;
	private readonly backgroundColor: string | null;
	private readonly fps: number;
	private orderedItems!: TimelineItem[];
	private activeIndex!: ActiveItemsIndex;
	private transitions!: PreparedTransition[];
	private itemsById!: Map<string, TimelineItem>;
	private motionContext!: AnimatedItemMotionContext;
	private readonly burnSubtitles: boolean;
	private readonly trackOrderById: Map<string, number>;
	private readonly maskTrackIndex: ShapeMaskTrackIndex;
	private adjustmentLayers!: AdjustmentLayerScope[];
	private readonly videoTracks = new Map<string, Promise<InputVideoTrack | null>>();
	private readonly decoders = new Map<string, ResilientVideoFrameDecoder>();
	private readonly activeDecoders = new Set<string>();
	private decoding!: Map<
		string,
		{
			key: string;
			end: number;
			clips?: readonly TimelineItem[];
			maxSequentialGapSeconds?: number;
		}
	>;
	private readonly imageCache = new Map<string, Promise<ImageBitmap>>();
	private readonly inputs: Input[] = [];
	private stackCompositor: CanvasStackCompositor | null = null;
	private readonly itemRasterizer: ItemRasterizer;
	private readonly nestedRenderers = new Map<string, TimelineFrameRenderer>();
	/** Pictures of nested sequences in the current frame. */
	private nestedPictures: VideoFrame[] = [];
	private readonly activeNestedRenderers = new Set<string>();
	private lottieProvider: LottieFrameProvider | null = null;
	private lottieProviderPromise: Promise<LottieFrameProvider> | null = null;
	private readonly lottieBlobs = new Map<string, Blob>();
	private readonly lottieSpecs = new Map<string, Promise<LottieRenderSpec>>();
	private readonly gpuRasters = new Map<
		string,
		{
			source: CanvasImageSource & TexImageSource;
			revision: number | undefined;
			canvas: OffscreenCanvas;
			width: number;
			height: number;
			referenceSize: { width: number; height: number };
		}
	>();
	private readonly gpuRing: GpuCanvasRing | null;
	private readonly decoderHardwareAcceleration: HardwareAcceleration;
	private readonly directGpuFrame: boolean;
	private readonly disposal = new RenderDisposalGate(() => this.disposeResources());
	private pictureComposer: VideoPictureComposer | null = null;
	private renderTail: Promise<void> = Promise.resolve();
	private pendingRenders = 0;
	private lastExpectedFrame = Infinity;

	constructor(
		private readonly project: Project,
		options: TimelineFrameRenderOptions = {},
		private readonly ancestry: ReadonlySet<string> = new Set()
	) {
		const outputWidth = options.width ?? project.metadata.width;
		const outputHeight = options.height ?? project.metadata.height;
		const scale = Math.min(
			outputWidth / project.metadata.width,
			outputHeight / project.metadata.height
		);
		this.width = Math.max(1, Math.round(project.metadata.width * scale));
		this.height = Math.max(1, Math.round(project.metadata.height * scale));
		this.canvas = new OffscreenCanvas(outputWidth, outputHeight);
		// Keep the authored canvas boundary before fitting the complete composition into
		// another output format. Off-canvas layers must not leak into the letterbox bars.
		this.compositionCanvas =
			this.width === outputWidth && this.height === outputHeight
				? this.canvas
				: new OffscreenCanvas(this.width, this.height);
		// The first request for a context settles its attributes.
		if (options.opaque) this.canvas.getContext('2d', { alpha: false });
		this.gpuRing =
			options.gpuRingSlots && options.gpuRingSlots > 1 && this.compositionCanvas === this.canvas
				? new GpuCanvasRing(outputWidth, outputHeight, options.gpuRingSlots, options.opaque ?? true)
				: null;
		this.decoderHardwareAcceleration = options.decoderHardwareAcceleration ?? 'no-preference';
		this.directGpuFrame = options.directGpuFrame === true;
		this.backgroundColor =
			options.backgroundColor !== undefined
				? options.backgroundColor
				: (project.metadata.backgroundColor ?? '#000000');
		this.fps = project.metadata.fps;
		this.itemRasterizer = new ItemRasterizer(this.width, this.height, this.fps);
		const items = project.timeline?.items ?? [];
		const tracks = project.timeline?.tracks ?? [];
		this.trackOrderById = new Map(tracks.map((track) => [track.id, track.order]));
		this.maskTrackIndex = buildShapeMaskTrackIndex(tracks);
		this.burnSubtitles = options.burnSubtitles ?? true;
		this.applyItems(items);
	}

	/**
	 * Replaces the authored item list (for example when nested composition control
	 * overrides change) while keeping GPU contexts, video decoders, and caches warm.
	 */
	updateItems(items: TimelineItem[]): void {
		this.applyItems(items);
		for (const entry of this.gpuRasters.values()) {
			entry.canvas.width = 0;
			entry.canvas.height = 0;
		}
		this.gpuRasters.clear();
		this.resetIncremental();
	}

	private applyItems(items: TimelineItem[]): void {
		const tracks = this.project.timeline?.tracks ?? [];
		this.motionContext = {
			fps: this.fps,
			frameWidth: this.project.metadata.width,
			frameHeight: this.project.metadata.height,
			items,
			itemById: new Map(items.map((item) => [item.id, item]))
		};
		this.adjustmentLayers = collectAdjustmentLayers(items, tracks);
		this.orderedItems = paintOrder(items, tracks).filter(
			(item) =>
				item.type === 'video' ||
				item.type === 'image' ||
				item.type === 'lottie' ||
				item.type === 'text' ||
				item.type === 'shape' ||
				item.type === 'background' ||
				item.type === 'composition' ||
				(this.burnSubtitles && item.type === 'subtitle')
		);
		this.itemsById = new Map(this.orderedItems.map((item) => [item.id, item]));
		this.activeIndex = new ActiveItemsIndex(this.orderedItems);
		this.transitions = prepareTransitionBlends(
			this.project.timeline?.transitions ?? [],
			this.itemsById
		);
		this.decoding = this.planDecoding();
	}

	private async openVideoTrack(
		mediaId: string,
		videoStreamIndex?: number
	): Promise<InputVideoTrack | null> {
		const media = mediaPool.get(mediaId);
		if (!media) return null;
		const blob = await resolveMediaBlob(media);
		const input = new Input({
			source: blockSource(blob),
			formats: ALL_FORMATS
		});
		this.inputs.push(input);
		const videoTrack =
			videoStreamIndex === undefined
				? await input.getPrimaryVideoTrack()
				: ((await input.getVideoTracks())[videoStreamIndex] ?? null);
		if (!videoTrack) return null;
		await ensureProResDecoderForCodec(videoTrack.codec);
		return videoTrack;
	}

	/** One track per media stream: clips may show different video streams of a file. */
	private trackOf(mediaId: string, videoStreamIndex?: number): Promise<InputVideoTrack | null> {
		const key = videoStreamIndex === undefined ? mediaId : `${mediaId}~v${videoStreamIndex}`;
		let track = this.videoTracks.get(key);
		if (!track) {
			track = this.openVideoTrack(mediaId, videoStreamIndex);
			this.videoTracks.set(key, track);
		}
		return track;
	}

	private async getDecoder(item: TimelineItem): Promise<ResilientVideoFrameDecoder | null> {
		const mediaId = item.mediaId;
		if (!mediaId) return null;
		const plan = this.decoding.get(item.id)!;
		const { key } = plan;
		this.activeDecoders.add(key);
		const videoTrack = await this.trackOf(mediaId, item.videoStreamIndex);
		if (!videoTrack) return null;
		const existing = this.decoders.get(key);
		if (existing) return existing;
		const sourceColorSpace = await videoTrack.getColorSpace().catch(() => null);
		const decoder = new ResilientVideoFrameDecoder(
			(hardwareAcceleration) => createBoundedVideoSampleSink(videoTrack, { hardwareAcceleration }),
			{
				width: this.width,
				height: this.height,
				preserveSource: item.demo?.role === 'screen',
				reverse: item.isReversed,
				hardwareAcceleration: this.decoderHardwareAcceleration,
				directGpuFrame: this.directGpuFrame,
				sourceColorSpace,
				sourceCodec: videoTrack.codec ?? mediaPool.get(mediaId)?.codec ?? null,
				maxSequentialGapSeconds: plan.maxSequentialGapSeconds
			}
		);
		this.decoders.set(key, decoder);
		return decoder;
	}

	/**
	 * Which decoder each clip uses, and until which frame it goes on without a pause. Clips can
	 * show different times of a source at once. Those that show the same times, like the parts of
	 * a clip that was split or a blurred copy behind it, share one. Non-overlapping abutting
	 * jump cuts that advance monotonically within a small forward gap also reuse one decoder so
	 * rendered cuts avoid re-decoding from the preceding keyframe at every splice point.
	 */
	private planDecoding(): Map<
		string,
		{
			key: string;
			end: number;
			clips?: readonly TimelineItem[];
			maxSequentialGapSeconds?: number;
		}
	> {
		const sharing = new Map<string, TimelineItem[]>();
		for (const item of this.orderedItems) {
			if (item.type !== 'video') continue;
			const key = this.decoderKey(item);
			const others = sharing.get(key);
			if (others) others.push(item);
			else sharing.set(key, [item]);
		}
		const ends = new Map<string, number>();
		const inTransition = new Set<string>();
		for (const { transition, window } of this.transitions) {
			ends.set(transition.fromItemId, window.endFrame);
			inTransition.add(transition.fromItemId);
			inTransition.add(transition.toItemId);
		}
		const planned = new Map<
			string,
			{
				key: string;
				end: number;
				clips?: TimelineItem[];
				maxSequentialGapSeconds?: number;
			}
		>();
		for (const [key, items] of sharing) {
			let run: {
				key: string;
				end: number;
				clips?: TimelineItem[];
				maxSequentialGapSeconds?: number;
			} = { key, end: -Infinity };
			for (const item of items.sort((left, right) => left.from - right.from)) {
				if (item.from > run.end) run = { key, end: -Infinity };
				const end = Math.max(item.from + item.durationInFrames, ends.get(item.id) ?? 0);
				run.end = Math.max(run.end, end);
				planned.set(item.id, run);
			}
		}

		// Chain abutting forward jump cuts on the same source stream when stepping forward
		// through the already-open decoder is cheaper than seeking back to an earlier IDR.
		const byStream = new Map<string, TimelineItem[]>();
		for (const item of this.orderedItems) {
			if (
				item.type !== 'video' ||
				!item.mediaId ||
				item.isReversed ||
				hasVariableSpeed(item) ||
				(item.speed ?? 1) <= 0 ||
				inTransition.has(item.id)
			) {
				continue;
			}
			const streamKey = JSON.stringify([
				item.mediaId,
				item.videoStreamIndex,
				item.demo?.role === 'screen'
			]);
			const list = byStream.get(streamKey);
			if (list) list.push(item);
			else byStream.set(streamKey, [item]);
		}
		for (const clips of byStream.values()) {
			if (clips.length < 2) continue;
			clips.sort((a, b) => a.from - b.from);
			const gop = mediaPool.get(clips[0]!.mediaId!)?.gopInterval;
			const maxJumpGap =
				gop && Number.isFinite(gop) && gop > 0 ? Math.min(3.5, Math.max(1, gop * 0.45)) : 1;
			const overlapsOther = new Set<string>();
			let maxEnd = -Infinity;
			let maxEndItem: TimelineItem | null = null;
			for (const clip of clips) {
				const clipEnd = clip.from + clip.durationInFrames;
				if (clip.from < maxEnd && maxEndItem) {
					overlapsOther.add(clip.id);
					overlapsOther.add(maxEndItem.id);
				}
				if (clipEnd > maxEnd) {
					maxEnd = clipEnd;
					maxEndItem = clip;
				}
			}
			let chain: {
				key: string;
				end: number;
				clips: TimelineItem[];
				maxSequentialGapSeconds: number;
			} | null = null;
			let prevEndSrc = -Infinity;
			for (const clip of clips) {
				const clipEnd = clip.from + clip.durationInFrames;
				if (overlapsOther.has(clip.id)) {
					chain = null;
					continue;
				}
				const existing = planned.get(clip.id)!;
				const startSrc = frameToSourceSeconds(clip, clip.from, this.fps);
				const endSrc = frameToSourceSeconds(clip, Math.max(clip.from, clipEnd - 1), this.fps);
				if (
					chain &&
					clip.from === chain.end &&
					startSrc >= prevEndSrc - SAME_TIME &&
					startSrc - prevEndSrc <= maxJumpGap
				) {
					chain.end = clipEnd;
					chain.clips.push(clip);
					planned.set(clip.id, chain);
				} else {
					chain = {
						key: existing.key,
						end: clipEnd,
						clips: [clip],
						maxSequentialGapSeconds: maxJumpGap
					};
					planned.set(clip.id, chain);
				}
				prevEndSrc = endSrc;
			}
		}
		return planned;
	}

	private decoderKey(item: TimelineItem): string {
		if (item.isReversed || hasVariableSpeed(item)) return item.id;
		// Constant speed: one time and the speed say all.
		const start = unboundedSourceSeconds(item, 0, this.fps);
		return JSON.stringify([
			item.mediaId,
			item.videoStreamIndex,
			item.demo?.role === 'screen',
			// Any further apart, the earlier one would start the decoder over and close the other's frame.
			Math.round(start / SAME_TIME),
			item.speed ?? 1
		]);
	}

	private async getLottieBlob(mediaId: string): Promise<Blob | null> {
		const cached = this.lottieBlobs.get(mediaId);
		if (cached) return cached;
		const media = mediaPool.get(mediaId);
		if (!media) return null;
		const blob = await resolveMediaBlob(media);
		this.lottieBlobs.set(mediaId, blob);
		return blob;
	}

	private getLottieSpec(item: TimelineItem, blob: Blob): Promise<LottieRenderSpec> {
		const input = {
			animationId: item.lottieAnimationId,
			themeId: item.lottieThemeId,
			textOverrides: item.lottieTextOverrides,
			colorOverrides: item.lottieColorOverrides,
			slotOverrides: item.lottieSlotOverrides
		};
		const signature = lottieRenderSignature(input);
		const key = `${item.id}:${signature}`;
		let spec = this.lottieSpecs.get(key);
		if (!spec) {
			spec = blob
				.arrayBuffer()
				.then((buffer) => resolveLottieRenderSpec(new Uint8Array(buffer), input));
			this.lottieSpecs.set(key, spec);
		}
		return spec;
	}

	private async animatedImageSource(
		item: TimelineItem,
		mediaId: string,
		frame: number,
		animatedFrames: Map<string, Promise<AnimatedImageLease>>
	): Promise<StackLayerSource | null> {
		const media = mediaPool.get(mediaId);
		if (!isAnimatedImageMedia(media)) return null;
		let framesPromise = animatedFrames.get(mediaId);
		if (!framesPromise) {
			if (!media) return null;
			framesPromise = animatedImageCache.acquire(media);
			animatedFrames.set(mediaId, framesPromise);
		}
		let resolved: AnimatedImageLease['frames'];
		try {
			resolved = (await framesPromise).frames;
		} catch (error) {
			// Known animations must fail clearly so a static poster cannot hide a broken loop.
			throw new Error(
				`Animated image decode failed for ${media?.fileName ?? mediaId}: ${error instanceof Error ? error.message : String(error)}`
			);
		}
		if (!resolved || !(resolved.totalDurationMs > 0)) {
			throw new Error(`Animated image has no playable duration: ${media?.fileName ?? mediaId}`);
		}
		const index = animatedFrameIndexForItem({
			frame,
			fromFrame: item.from,
			sourceStart: item.sourceStart,
			sourceFps: item.sourceFps,
			fps: this.fps,
			speed: item.speed ?? 1,
			reversed: item.isReversed === true,
			totalDurationMs: resolved.totalDurationMs,
			cumulativeDelaysMs: resolved.cumulativeDelaysMs
		});
		const bitmap = resolved.frames[index];
		if (!bitmap) {
			throw new Error(`Animated image frame ${index} missing for ${media?.fileName ?? mediaId}`);
		}
		return { source: bitmap, width: resolved.width, height: resolved.height };
	}

	/** The last frame that will be asked for in order, so no decoder works beyond it. */
	expectUntil(frame: number): void {
		this.lastExpectedFrame = frame;
	}

	private *sourceTimestampsAfter(item: TimelineItem, frame: number): Generator<number> {
		const plan = this.decoding.get(item.id)!;
		if (plan.clips && plan.clips.length > 1) {
			let startIdx = 0;
			let lo = 0;
			let hi = plan.clips.length - 1;
			while (lo <= hi) {
				const mid = (lo + hi) >>> 1;
				if (plan.clips[mid]!.from < item.from) lo = mid + 1;
				else {
					startIdx = mid;
					hi = mid - 1;
				}
			}
			for (let i = startIdx; i < plan.clips.length; i++) {
				const clip = plan.clips[i]!;
				if (clip.from > this.lastExpectedFrame) break;
				const firstF = clip === item ? frame + 1 : clip.from;
				const lastF = Math.min(clip.from + clip.durationInFrames - 1, this.lastExpectedFrame);
				if (lastF >= firstF) yield frameToSourceSeconds(clip, lastF, this.fps);
			}
			return;
		}
		const { end } = plan;
		// The last expected frame can change while a decoder is working through this.
		for (let next = frame + 1; next < end && next <= this.lastExpectedFrame; next++)
			yield frameToSourceSeconds(item, next, this.fps);
	}

	/** Release open video decoders between render and splice work while keeping container tracks open. */
	releaseDecoders(): void {
		for (const decoder of this.decoders.values()) decoder.dispose();
		this.decoders.clear();
		this.activeDecoders.clear();
	}

	private async sourceForItem(
		resolvedItem: TimelineItem,
		originalItem: TimelineItem,
		frame: number,
		animatedFrames: Map<string, Promise<AnimatedImageLease>>,
		asDecoded: boolean
	): Promise<PictureLayerSource | null> {
		if (resolvedItem.type === 'background') return null;
		if (
			resolvedItem.type === 'subtitle' ||
			resolvedItem.type === 'text' ||
			resolvedItem.type === 'shape'
		) {
			if (asDecoded && resolvedItem.type === 'shape') {
				const solidColor = solidRectangleShapeColour(resolvedItem);
				if (solidColor) {
					const width = Math.max(1, Math.round(resolvedItem.transform?.width ?? this.width));
					const height = Math.max(1, Math.round(resolvedItem.transform?.height ?? this.height));
					return {
						source: this.canvas,
						width,
						height,
						opaque: true,
						solidColor,
						referenceSize: {
							width: (width * this.project.metadata.width) / this.width,
							height: (height * this.project.metadata.height) / this.height
						},
						drawable: () => {
							const raster = this.itemRasterizer.render(resolvedItem, frame);
							return Promise.resolve(
								raster
									? {
											...raster,
											referenceSize: {
												width: (raster.width * this.project.metadata.width) / this.width,
												height: (raster.height * this.project.metadata.height) / this.height
											}
										}
									: null
							);
						}
					};
				}
			}
			const source = this.itemRasterizer.render(resolvedItem, frame);
			if (!source) return null;
			const referenceSize = {
				width: (source.width * this.project.metadata.width) / this.width,
				height: (source.height * this.project.metadata.height) / this.height
			};
			// In GPU export mode, cache unchanged text/subtitle/shape rasters on a GPU-backed
			// OffscreenCanvas so they upload once across repeated frames.
			if (!asDecoded && this.gpuRing && source.width > 0 && source.height > 0) {
				const cached = this.gpuRasters.get(resolvedItem.id);
				if (
					cached &&
					cached.source === source.source &&
					cached.revision === source.revision &&
					cached.width === source.width &&
					cached.height === source.height
				) {
					return {
						source: cached.canvas,
						width: cached.width,
						height: cached.height,
						referenceSize: cached.referenceSize
					};
				}
				const canvas = cached?.canvas ?? new OffscreenCanvas(source.width, source.height);
				if (canvas.width !== source.width) canvas.width = source.width;
				if (canvas.height !== source.height) canvas.height = source.height;
				const ctx = canvas.getContext('2d');
				if (ctx) {
					ctx.clearRect(0, 0, source.width, source.height);
					ctx.drawImage(source.source, 0, 0);
					if (!cached && this.gpuRasters.size >= MAX_GPU_RASTER_CACHE) {
						const oldestKey = this.gpuRasters.keys().next().value;
						if (oldestKey !== undefined) {
							const oldest = this.gpuRasters.get(oldestKey);
							if (oldest) {
								oldest.canvas.width = 0;
								oldest.canvas.height = 0;
							}
							this.gpuRasters.delete(oldestKey);
						}
					}
					this.gpuRasters.set(resolvedItem.id, {
						source: source.source,
						revision: source.revision,
						canvas,
						width: source.width,
						height: source.height,
						referenceSize
					});
					return {
						source: canvas,
						width: source.width,
						height: source.height,
						referenceSize
					};
				}
			}
			return {
				...source,
				referenceSize
			};
		}
		if (resolvedItem.type === 'composition' && resolvedItem.compositionId) {
			if (this.ancestry.has(resolvedItem.compositionId)) return null;
			const composition = this.project.timeline?.compositions?.find(
				(candidate) => candidate.id === resolvedItem.compositionId
			);
			if (!composition) return null;
			const rendererKey = `${composition.id}:${originalItem.id}:${JSON.stringify(originalItem.compositionControlOverrides ?? {})}`;
			this.activeNestedRenderers.add(rendererKey);
			let renderer = this.nestedRenderers.get(rendererKey);
			if (!renderer) {
				const compositionItems = applyCompositionControlOverrides(
					composition.items,
					composition.compositionControls,
					originalItem.compositionControlOverrides
				);
				renderer = new TimelineFrameRenderer(
					{
						...this.project,
						metadata: {
							width: composition.width,
							height: composition.height,
							fps: composition.fps,
							backgroundColor: composition.backgroundColor ?? '#000000'
						},
						timeline: {
							pointerTracks: composition.pointerTracks,
							items: compositionItems,
							tracks: composition.tracks,
							transitions: composition.transitions,
							compositions: this.project.timeline?.compositions
						}
					},
					{
						width: composition.width,
						height: composition.height,
						burnSubtitles: true,
						backgroundColor: composition.backgroundColor ?? this.backgroundColor
					},
					new Set([...this.ancestry, composition.id])
				);
				this.nestedRenderers.set(rendererKey, renderer);
			}
			const nestedFrame = Math.max(
				0,
				Math.floor(
					frameToSourceSeconds(originalItem, frame, this.fps) *
						(originalItem.sourceFps ?? composition.fps)
				)
			);
			const { width, height } = composition;
			if (asDecoded && width % 2 === 0 && height % 2 === 0 && renderer.backgroundColor !== null) {
				const picture = await renderer.renderActiveFrame(nestedFrame, renderer.composer());
				if (picture) this.nestedPictures.push(picture);
				return {
					source: picture ?? renderer.canvas,
					width,
					height,
					opaque: picture !== null
				};
			}
			const source = await renderer.render(nestedFrame);
			return { source, width, height };
		}
		if (!resolvedItem.mediaId) return null;
		if (resolvedItem.type === 'lottie') {
			const blob = await this.getLottieBlob(resolvedItem.mediaId);
			if (!blob) return null;
			const spec = await this.getLottieSpec(originalItem, blob);
			const width = Math.max(
				1,
				Math.round(resolvedItem.transform?.width ?? resolvedItem.sourceWidth ?? this.width)
			);
			const height = Math.max(
				1,
				Math.round(resolvedItem.transform?.height ?? resolvedItem.sourceHeight ?? this.height)
			);
			const lottieFrame = mapTimelineFrameToLottieFrame({
				localFrame: frame - originalItem.from + (originalItem.lottiePhaseOffset ?? 0),
				projectFps: this.fps,
				speed: originalItem.speed ?? 1,
				totalFrames: originalItem.lottieTotalFrames ?? 1,
				frameRate: originalItem.lottieFrameRate ?? originalItem.sourceFps ?? 30,
				loop: originalItem.lottieLoop ?? true,
				reversed: originalItem.lottieReversed,
				loopMode: originalItem.lottieLoopMode,
				segmentStart: originalItem.lottieSegmentStart,
				segmentEnd: originalItem.lottieSegmentEnd
			});
			if (!this.lottieProvider) {
				if (!this.lottieProviderPromise) {
					this.lottieProviderPromise = import('../lottie/frame-provider')
						.then(({ LottieFrameProvider }) => {
							const provider = new LottieFrameProvider();
							this.lottieProvider = provider;
							return provider;
						})
						.catch((error) => {
							this.lottieProviderPromise = null;
							throw error;
						});
				}
				await this.lottieProviderPromise;
			}
			const source = await this.lottieProvider!.source(
				originalItem.id,
				blob,
				width,
				height,
				lottieFrame,
				spec
			);
			return source
				? {
						source,
						width,
						height,
						referenceSize: {
							width: (width * this.project.metadata.width) / this.width,
							height: (height * this.project.metadata.height) / this.height
						}
					}
				: null;
		}
		if (resolvedItem.type === 'video') {
			const decoder = await this.getDecoder(originalItem);
			if (!decoder) return null;
			const read = (decoded: boolean): Promise<PictureLayerSource | null> =>
				decoder.getFrame(
					frameToSourceSeconds(originalItem, frame, this.fps),
					() => this.sourceTimestampsAfter(originalItem, frame),
					decoded
				);
			const source = await read(asDecoded);
			return source?.turns === undefined ? source : { ...source, drawable: () => read(false) };
		}
		if (resolvedItem.mediaId) {
			const animated = await this.animatedImageSource(
				originalItem,
				resolvedItem.mediaId,
				frame,
				animatedFrames
			);
			if (animated) return animated;
		}
		let pendingBitmap = this.imageCache.get(resolvedItem.mediaId);
		if (!pendingBitmap) {
			const media = mediaPool.get(resolvedItem.mediaId);
			if (!media) return null;
			// Transition branches can request the same image concurrently.
			pendingBitmap = resolveMediaBlob(media).then((blob) =>
				createImageBitmap(blob, { imageOrientation: 'from-image' })
			);
			this.imageCache.set(resolvedItem.mediaId, pendingBitmap);
		}
		const bitmap = await pendingBitmap;
		const mimeType = mediaPool.get(resolvedItem.mediaId)?.mimeType;
		return {
			source: bitmap,
			width: bitmap.width,
			height: bitmap.height,
			opaque: mimeType === 'image/jpeg' ? true : undefined
		};
	}

	render(frame: number): Promise<OffscreenCanvas> {
		this.pendingRenders++;
		const rendered = this.renderTail.then(async () => {
			try {
				await this.renderActiveFrame(frame);
				const { canvas } = this;
				if (this.pendingRenders === 1) return canvas;
				// Concurrent callers may consume their result after the next frame starts.
				// Sequential exports keep the reusable canvas and avoid this extra copy.
				const snapshot = new OffscreenCanvas(canvas.width, canvas.height);
				snapshot.getContext('2d')!.drawImage(canvas, 0, 0);
				return snapshot;
			} finally {
				this.pendingRenders--;
			}
		});
		this.renderTail = rendered.then(
			() => undefined,
			() => undefined
		);
		return rendered;
	}

	/**
	 * The same frame for an encoder that reads memory. Most frames then need no drawing.
	 * Ask for one at a time, and close it.
	 */
	async renderPicture(frame: number): Promise<VideoFrame> {
		return (await this.renderPictureWithKind(frame)).frame;
	}

	/** Reset incremental damage state (called at the start of each damage-tracked segment). */
	resetIncremental(): void {
		this.pictureComposer?.resetIncremental();
	}

	/** 1 KB luma grid fingerprint of the last `renderPicture()` frame for fast probe bailout. */
	probeFingerprint(): Uint8Array | 'untouched' | null {
		return this.pictureComposer?.probeFingerprint() ?? null;
	}

	/**
	 * Compose one frame incrementally into planar memory, returning changed macroblock hints or
	 * null when this frame requires the canvas.
	 */
	renderIncremental(
		frame: number,
		options?: IncrementalComposeOptions
	): Promise<IncrementalPicture | null> {
		if (this.compositionCanvas !== this.canvas) return Promise.resolve(null);
		const composer = this.composer();
		return this.withFrameSources('Incremental', async (animatedFrames) => {
			this.activeDecoders.clear();
			this.activeNestedRenderers.clear();
			const outputEffects = sequenceColorGradeEffectsAtFrame(this.adjustmentLayers, frame);
			const steps = await this.resolveSteps(frame, animatedFrames, true);
			const result = await composer.composeIncremental(
				steps,
				frame,
				this.backgroundColor,
				outputEffects,
				options
			);
			this.itemRasterizer.release();
			this.releaseInactiveSources();
			return result;
		});
	}

	/** Render one unique static frame to tight I420 planes (planar fast path or canvas fallback). */
	async renderStaticPlanes(frame: number): Promise<Uint8Array<ArrayBuffer>> {
		const composer = this.composer();
		const incremental = await this.renderIncremental(frame);
		if (incremental) return incremental.planes;
		await this.renderActiveFrame(frame);
		return composer.fromCanvasPlanes(this.canvas);
	}

	/**
	 * Check whether `frame` has identical resolved steps to `prevKey` (same decoded VideoFrame /
	 * ImageBitmap references and layer properties). When identical, skips composing entirely.
	 */
	renderIfChanged(
		frame: number,
		prevKey: FrameStepKey | null,
		fromMemory: boolean
	): Promise<
		| { repeated: true; key: FrameStepKey }
		| {
				repeated: false;
				key: FrameStepKey | null;
				picture: VideoFrame | OffscreenCanvas;
		  }
	> {
		const composer = fromMemory ? this.composer() : undefined;
		return this.withFrameSources('RepeatCheck', async (animatedFrames) => {
			this.activeDecoders.clear();
			this.activeNestedRenderers.clear();
			const outputEffects = sequenceColorGradeEffectsAtFrame(this.adjustmentLayers, frame);
			const inMemory = composer !== undefined && this.compositionCanvas === this.canvas;
			const steps = await this.resolveSteps(frame, animatedFrames, inMemory);
			const key = frameStepKey(steps, this.backgroundColor, outputEffects);
			if (key && prevKey && sameFrameStepKey(key, prevKey)) {
				this.itemRasterizer.release();
				this.releaseInactiveSources();
				return { repeated: true, key };
			}
			if (inMemory) {
				const picture = await composer.compose(steps, frame, this.backgroundColor, outputEffects);
				if (picture) {
					this.itemRasterizer.release();
					this.releaseInactiveSources();
					return { repeated: false, key, picture };
				}
			}
			if (!fromMemory && this.gpuRing) {
				const slot = this.gpuRing.next();
				const stack = this.stack();
				stack.setTargetCanvas(slot.canvas, slot.context);
				await this.paintStepsToStack(stack, steps, outputEffects, frame);
				this.releaseInactiveSources();
				return { repeated: false, key, picture: slot.canvas };
			}
			await this.drawStepsToCanvas(steps, frame, outputEffects);
			this.itemRasterizer.release();
			this.releaseInactiveSources();
			return {
				repeated: false,
				key,
				picture: fromMemory ? this.composer().fromCanvas(this.canvas) : this.canvas
			};
		});
	}

	/** Like `renderPicture`, also reporting whether the frame bypassed composition untouched. */
	async renderPictureWithKind(
		frame: number
	): Promise<{ frame: VideoFrame; kind: 'passthrough' | 'memory' }> {
		const composer = this.composer();
		const picture = await this.renderActiveFrame(frame, composer);
		if (picture) {
			return {
				frame: picture,
				kind: composer.lastComposeWasPassthrough ? 'passthrough' : 'memory'
			};
		}
		return { frame: composer.fromCanvas(this.canvas), kind: 'memory' };
	}

	/**
	 * Direct decoded-frame passthrough for pure full-frame video exports on hardware encoders.
	 * Passes matching decoded `VideoFrame`s straight through without drawing to the canvas, and
	 * falls back to `VIDEO_COLOR_SPACE` if an individual frame cannot pass through directly so
	 * every segment keeps identical stream headers.
	 */
	async renderDirectVideoFrame(
		frame: number
	): Promise<{ frame: VideoFrame; kind: 'passthrough' | 'memory' }> {
		const direct = await this.withFrameSources('Frame', async (animatedFrames) => {
			this.activeDecoders.clear();
			this.activeNestedRenderers.clear();
			const outputEffects =
				this.adjustmentLayers.length > 0
					? sequenceColorGradeEffectsAtFrame(this.adjustmentLayers, frame)
					: [];
			const steps = await this.resolveSteps(frame, animatedFrames, true);
			if (
				this.compositionCanvas === this.canvas &&
				outputEffects.length === 0 &&
				steps.length === 1 &&
				!('transition' in steps[0]!)
			) {
				const untouched = untouchedVideoFrame(steps[0]!, this.width, this.height);
				if (untouched) {
					this.itemRasterizer.release();
					this.releaseInactiveSources();
					return untouched.clone();
				}
			}
			const stack = this.stack();
			await this.paintStepsToStack(stack, steps, outputEffects, frame);
			if (this.compositionCanvas !== this.canvas) {
				const context = this.canvas.getContext('2d')!;
				context.clearRect(0, 0, this.canvas.width, this.canvas.height);
				if (this.backgroundColor !== null) {
					context.fillStyle = this.backgroundColor;
					context.fillRect(0, 0, this.canvas.width, this.canvas.height);
				}
				context.drawImage(
					this.compositionCanvas,
					(this.canvas.width - this.width) / 2,
					(this.canvas.height - this.height) / 2
				);
			}
			this.releaseInactiveSources();
			return null;
		});
		if (direct) return { frame: direct, kind: 'passthrough' };
		return { frame: this.composer().fromCanvas(this.canvas), kind: 'memory' };
	}

	/**
	 * Render a frame onto the next rotating GPU canvas slot so async hardware encoders holding
	 * several frames in flight do not trigger copy-on-write stalls on a single canvas.
	 */
	async renderGpuFrame(frame: number): Promise<OffscreenCanvas> {
		if (!this.gpuRing) return this.render(frame);
		const slot = this.gpuRing.next();
		await this.withFrameSources('Frame', async (animatedFrames) => {
			this.activeDecoders.clear();
			this.activeNestedRenderers.clear();
			const outputEffects =
				this.adjustmentLayers.length > 0
					? sequenceColorGradeEffectsAtFrame(this.adjustmentLayers, frame)
					: [];
			const steps = await this.resolveSteps(frame, animatedFrames, false);
			const stack = this.stack();
			stack.setTargetCanvas(slot.canvas, slot.context);
			await this.paintStepsToStack(stack, steps, outputEffects, frame);
			this.releaseInactiveSources();
		});
		return slot.canvas;
	}

	private async paintStepsToStack(
		stack: CanvasStackCompositor,
		steps: readonly PictureStep[],
		outputEffects: TimelineItem['effects'],
		frame: number
	): Promise<void> {
		const first = steps[0];
		const firstHidesBackdrop =
			first !== undefined &&
			!('transition' in first) &&
			hidesPicture(first, this.width, this.height);
		stack.beginFrame(this.width, this.height, this.backgroundColor, firstHidesBackdrop);
		const time = frame / this.fps;
		for (let i = 0; i < steps.length; i++) {
			const step = steps[i]!;
			if ('transition' in step) {
				const { transition, progress } = step;
				const outgoing = await drawable(step.outgoing);
				const incoming = await drawable(step.incoming);
				stack.compositeTransition(outgoing, incoming, transition, progress, time);
				continue;
			}
			const { source, item, alpha, masks } = await drawable(step);
			stack.compositeLayer(source, item, alpha, time, masks, i === 0 && firstHidesBackdrop);
		}
		this.itemRasterizer.release();
		stack.applyOutputEffects(outputEffects, time);
		stack.assertExactRender();
	}
	/** Made for the first frame that is drawn: it takes a GPU context, which others never need. */
	private stack(): CanvasStackCompositor {
		this.stackCompositor ??= new CanvasStackCompositor(
			this.compositionCanvas,
			this.transitions.length > 0,
			{
				referenceSize: {
					width: this.project.metadata.width,
					height: this.project.metadata.height
				},
				fps: this.fps
			}
		);
		return this.stackCompositor;
	}

	private composer(): VideoPictureComposer {
		this.pictureComposer ??= new VideoPictureComposer(this.canvas.width, this.canvas.height, () =>
			this.stack()
		);
		return this.pictureComposer;
	}

	/** Returns the composer's picture, or null with the frame on the canvas. */
	private renderActiveFrame(
		frame: number,
		composer?: VideoPictureComposer
	): Promise<VideoFrame | null> {
		return this.withFrameSources('Frame', (animatedFrames) =>
			this.renderFrame(frame, animatedFrames, composer)
		);
	}

	private async withFrameSources<Result>(
		profileName: string,
		run: (animatedFrames: Map<string, Promise<AnimatedImageLease>>) => Promise<Result>
	): Promise<Result> {
		// Queued work must not open sources after disposal has been requested.
		this.disposal.enter();
		const finishProfile = startProfileSpan('Video compose', profileName);
		const animatedFrames = new Map<string, Promise<AnimatedImageLease>>();
		try {
			return await run(animatedFrames);
		} finally {
			for (const pendingLease of animatedFrames.values()) {
				// A failed transition branch may finish before the other source has loaded.
				void pendingLease.then(
					(lease) => lease.release(),
					() => undefined
				);
			}
			this.disposal.leave();
			finishProfile?.();
		}
	}

	/** The clip's own track, for reading its packets. It stays open as long as the renderer. */
	videoTrack(mediaId: string): Promise<InputVideoTrack | null> {
		return this.trackOf(mediaId);
	}

	/**
	 * What covers a clip in this frame, bottom first, or null when that has to be drawn. The clip
	 * itself is not decoded. Ask for one frame at a time.
	 */
	coverPatches(frame: number, clipId: string): Promise<PicturePatch[] | null> {
		const composer = this.composer();
		return this.withFrameSources('Covers', async (animatedFrames) => {
			this.activeDecoders.clear();
			this.activeNestedRenderers.clear();
			const layers: PictureLayer[] = [];
			const masks = this.masksAtFrame(frame);
			for (const item of this.activeIndex.visibleAbove(frame, clipId)) {
				const layer = await this.resolveLayer(item, frame, masks, animatedFrames, false);
				if (layer && layer.alpha > 0) layers.push(layer);
			}
			const patches = composer.coverPatches(layers, frame);
			this.itemRasterizer.release();
			this.releaseInactiveSources();
			return patches;
		});
	}

	recyclePatches(patches: Iterable<PicturePatch>): void {
		this.pictureComposer?.recycle(patches);
	}

	private masksAtFrame(frame: number): TimelineItem[] {
		const raw = this.activeIndex.masksAt(frame);
		if (raw.length === 0) return [];
		const scaleX = this.width / this.project.metadata.width;
		const scaleY = this.height / this.project.metadata.height;
		return raw.map((item) =>
			scaleItemForCanvas(resolveAnimatedItemAt(item, frame, this.motionContext), scaleX, scaleY)
		);
	}

	/** One item as it looks in this frame, with its pixels, or null when it shows nothing. */
	private async resolveLayer(
		item: TimelineItem,
		frame: number,
		activeMasks: TimelineItem[],
		animatedFrames: Map<string, Promise<AnimatedImageLease>>,
		asDecoded: boolean
	): Promise<PictureLayer | null> {
		const animatedItem = resolveAnimatedItemAt(item, frame, this.motionContext);
		const needsEffects =
			this.adjustmentLayers.length > 0 ||
			animatedItem.effects?.some((effect) => !effect.enabled) === true;
		const withEffects = needsEffects
			? {
					...animatedItem,
					effects: effectsForItemAtFrame(
						animatedItem,
						this.trackOrderById.get(item.trackId) ?? 0,
						this.adjustmentLayers,
						frame
					)
				}
			: animatedItem;
		const scaleX = this.width / this.project.metadata.width;
		const scaleY = this.height / this.project.metadata.height;
		const scaled = scaleItemForCanvas(withEffects, scaleX, scaleY);
		const placed =
			scaled.demo || scaled.callout
				? demoFrame(scaled, {
						width: this.width,
						height: this.height,
						fps: this.fps,
						frame,
						tracks: this.project.timeline?.pointerTracks,
						items: this.orderedItems,
						resolve: (i) =>
							scaleItemForCanvas(
								resolveAnimatedItemAt(i, frame, this.motionContext),
								scaleX,
								scaleY
							)
					})
				: scaled;
		const resolvedItem = evaluateMotionFrame(placed, frame, this.fps);
		const source = await this.sourceForItem(resolvedItem, item, frame, animatedFrames, asDecoded);
		if (!source && resolvedItem.type !== 'background') return null;
		return {
			source,
			item: resolvedItem,
			alpha:
				itemOpacity(resolvedItem) * visualClipFadeOpacityAtFrame(resolvedItem, frame, this.fps),
			masks:
				activeMasks.length > 0
					? shapeMasksForTrack(activeMasks, item.trackId, this.maskTrackIndex)
					: []
		};
	}

	/**
	 * What shows in this frame, bottom first. `asDecoded` gives the frames of video as their
	 * decoders made them.
	 */
	private async resolveSteps(
		frame: number,
		animatedFrames: Map<string, Promise<AnimatedImageLease>>,
		asDecoded: boolean
	): Promise<PictureStep[]> {
		const masks = this.masksAtFrame(frame);
		const resolve = (item: TimelineItem | undefined): Promise<PictureLayer | null> | null =>
			item ? this.resolveLayer(item, frame, masks, animatedFrames, asDecoded) : null;
		const keep = (item: TimelineItem | undefined): void => {
			if (item?.type === 'video') this.activeDecoders.add(this.decoding.get(item.id)!.key);
		};
		const blends =
			this.transitions.length > 0 ? transitionBlendsAtFrame(this.transitions, frame) : null;
		if (!blends || blends.size === 0) {
			const visible = this.activeIndex.visibleAt(frame);
			const steps: PictureStep[] = [];
			let hidden = false;
			for (let i = visible.length - 1; i >= 0; i--) {
				const entry = visible[i]!;
				if (hidden) {
					keep(entry);
					continue;
				}
				const layer = await resolve(entry);
				if (!layer || layer.alpha <= 0) continue;
				steps.push(layer);
				hidden = hidesPicture(layer, this.width, this.height);
			}
			return steps.reverse();
		}
		const shown = new Set<TimelineItem | TransitionBlend>();
		for (const item of this.orderedItems) {
			if (item.type === 'shape' && item.isMask === true) continue;
			const blend = blends.get(item.id);
			if (blend) shown.add(blend);
			else if (isVisibleAtFrame(item, frame)) shown.add(item);
		}
		const steps: PictureStep[] = [];
		let hidden = false;
		// The top one first: what it hides needs no decoding, only its decoder kept where it is.
		for (const entry of [...shown].reverse()) {
			if ('transition' in entry) {
				const participants = [entry.outgoingId, entry.incomingId];
				if (hidden) {
					for (const id of participants) keep(this.itemsById.get(id));
					continue;
				}
				const [outgoing, incoming] = await Promise.all(
					participants.map((id) => resolve(this.itemsById.get(id)))
				);
				if (outgoing && incoming)
					steps.push({
						transition: entry.transition,
						progress: entry.progress,
						outgoing,
						incoming
					});
			} else if (hidden) keep(entry);
			else {
				const layer = await resolve(entry);
				if (!layer || layer.alpha <= 0) continue;
				steps.push(layer);
				hidden = hidesPicture(layer, this.width, this.height);
			}
		}
		return steps.reverse();
	}

	private async renderFrame(
		frame: number,
		animatedFrames: Map<string, Promise<AnimatedImageLease>>,
		composer?: VideoPictureComposer
	): Promise<VideoFrame | null> {
		this.activeDecoders.clear();
		this.activeNestedRenderers.clear();
		const outputEffects =
			this.adjustmentLayers.length > 0
				? sequenceColorGradeEffectsAtFrame(this.adjustmentLayers, frame)
				: [];
		const inMemory = composer !== undefined && this.compositionCanvas === this.canvas;
		const steps = await this.resolveSteps(frame, animatedFrames, inMemory);
		if (inMemory) {
			const picture = await composer.compose(steps, frame, this.backgroundColor, outputEffects);
			if (picture) {
				this.itemRasterizer.release();
				this.releaseInactiveSources();
				return picture;
			}
		}
		await this.drawStepsToCanvas(steps, frame, outputEffects);
		this.itemRasterizer.release();
		this.releaseInactiveSources();
		return null;
	}

	private async drawStepsToCanvas(
		steps: readonly PictureStep[],
		frame: number,
		outputEffects: TimelineItem['effects']
	): Promise<void> {
		const stack = this.stack();
		if (this.gpuRing) {
			const ctx = this.compositionCanvas.getContext('2d');
			if (ctx) stack.setTargetCanvas(this.compositionCanvas, ctx);
		}
		await this.paintStepsToStack(stack, steps, outputEffects, frame);
		if (this.compositionCanvas !== this.canvas) {
			const context = this.canvas.getContext('2d')!;
			context.clearRect(0, 0, this.canvas.width, this.canvas.height);
			if (this.backgroundColor !== null) {
				context.fillStyle = this.backgroundColor;
				context.fillRect(0, 0, this.canvas.width, this.canvas.height);
			}
			context.drawImage(
				this.compositionCanvas,
				(this.canvas.width - this.width) / 2,
				(this.canvas.height - this.height) / 2
			);
		}
	}

	private releaseInactiveSources(): void {
		this.closeNestedPictures();
		for (const [id, decoder] of this.decoders) {
			if (this.activeDecoders.has(id)) continue;
			decoder.dispose();
			this.decoders.delete(id);
		}
		for (const [id, renderer] of this.nestedRenderers) {
			if (this.activeNestedRenderers.has(id)) continue;
			renderer.dispose();
			this.nestedRenderers.delete(id);
		}
	}

	private closeNestedPictures(): void {
		for (const picture of this.nestedPictures) picture.close();
		this.nestedPictures = [];
	}

	dispose(): void {
		this.disposal.dispose();
	}

	private disposeResources(): void {
		this.closeNestedPictures();
		for (const decoder of this.decoders.values()) decoder.dispose();
		this.decoders.clear();
		for (const input of this.inputs) input.dispose?.();
		for (const renderer of this.nestedRenderers.values()) renderer.dispose();
		this.nestedRenderers.clear();
		for (const pendingBitmap of this.imageCache.values()) {
			// Also cover a decode still pending when the other transition branch fails.
			void pendingBitmap.then(
				(bitmap) => bitmap.close(),
				() => undefined
			);
		}
		this.imageCache.clear();
		this.lottieProvider?.destroy();
		this.lottieProvider = null;
		this.lottieProviderPromise = null;
		this.lottieBlobs.clear();
		this.lottieSpecs.clear();
		for (const cached of this.gpuRasters.values()) {
			cached.canvas.width = 0;
			cached.canvas.height = 0;
		}
		this.gpuRasters.clear();
		this.gpuRing?.dispose();
		this.itemRasterizer.dispose();
		this.pictureComposer?.dispose();
		this.stackCompositor?.dispose();
	}
}

export async function renderTimelineFrame(
	project: Project,
	frame: number,
	options: TimelineFrameRenderOptions & {
		mimeType?: 'image/png' | 'image/jpeg';
		quality?: number;
	} = {}
): Promise<Blob> {
	const renderer = new TimelineFrameRenderer(project, options);
	try {
		const only = Math.max(0, Math.round(frame));
		renderer.expectUntil(only);
		await renderer.render(only);
		const type = options.mimeType ?? 'image/png';
		return await renderer.canvas.convertToBlob(
			options.quality !== undefined ? { type, quality: options.quality } : { type }
		);
	} finally {
		renderer.dispose();
	}
}

function videoEncoding(codec: VideoCodec, bitrate: number): VideoEncodingConfig {
	return {
		codec,
		bitrate,
		keyFrameInterval: KEY_FRAME_SECONDS,
		latencyMode: 'quality'
	};
}

/** Compose a timeline frame and hand it to the encoder, waiting while the encoder is full. */
async function encodeFrame(
	renderer: TimelineFrameRenderer,
	destination: VideoSampleSource,
	frame: number,
	timestamp: number,
	fps: number,
	fromMemory: boolean
): Promise<void> {
	const picture = fromMemory ? await renderer.renderPicture(frame) : await renderer.render(frame);
	const sample = new VideoSample(picture, { timestamp, duration: 1 / fps });
	const finishEncode = startProfileSpan('Video encode', 'Submit frame');
	try {
		await destination.add(sample);
	} finally {
		sample.close();
		finishEncode?.();
	}
}

/** An encoder whose packets are what matters; the container around them is written once, later. */
async function openPacketEncoder(
	{ format, codec, bitrate }: VideoSegmentSettings,
	fps: number,
	onEncodedPacket: NonNullable<VideoEncodingConfig['onEncodedPacket']>
): Promise<{ output: Output; source: VideoSampleSource }> {
	const output = new Output({
		format: createOutputFormat(format),
		target: new NullTarget()
	});
	const source = new VideoSampleSource({
		...videoEncoding(codec, bitrate),
		onEncodedPacket
	});
	output.addVideoTrack(source, { frameRate: fps });
	await output.start();
	return { output, source };
}

export function sameBytes(left: Uint8Array | null, right: Uint8Array): boolean {
	return left?.length === right.length && left.every((byte, index) => byte === right[index]);
}

/** The decoder description this browser's encoder writes with these settings. */
export async function describeEncoder(
	settings: VideoSegmentSettings,
	fps: number
): Promise<Uint8Array | null> {
	if (typeof VideoEncoder !== 'undefined' && settings.hardwareEncode === true) {
		// SAFETY: Chromium reports deviceMemory on navigator; elsewhere it is undefined.
		const { deviceMemory } = globalThis.navigator as Navigator & {
			deviceMemory?: number;
		};
		const probeInput = {
			codec: settings.codec,
			width: settings.width,
			height: settings.height,
			bitrate: settings.bitrate,
			fps,
			cores: globalThis.navigator?.hardwareConcurrency ?? 4,
			memoryGb: deviceMemory
		};
		const cached = await getCachedHardwareCapabilities(probeInput)?.catch(() => null);
		if (cached?.hwSupported && cached.hwDescription) return cached.hwDescription.slice();
		if (cached && !cached.hwSupported) {
			const swConfig =
				cached.swConfig ??
				(await resolveSupportedEncoderConfig({
					codec: settings.codec,
					width: settings.width,
					height: settings.height,
					bitrate: settings.bitrate,
					fps,
					hardwareAcceleration: 'prefer-software'
				}));
			if (swConfig) return describeDirectEncoder(swConfig, fps);
		}
		// Spliced exports already need one encoder open to obtain avcC; reuse that exact open
		// to seed provisional hardware capabilities so startup does no extra probe work.
		const hwConfig = await resolveSupportedEncoderConfig({
			codec: settings.codec,
			width: settings.width,
			height: settings.height,
			bitrate: settings.bitrate,
			fps,
			hardwareAcceleration: 'prefer-hardware'
		});
		if (hwConfig) {
			const t0 = performance.now();
			const hwDescription = await describeDirectEncoder(hwConfig, fps).catch(() => null);
			if (hwDescription) {
				seedProvisionalHardwareFromDescribe(
					probeInput,
					hwConfig,
					hwDescription,
					performance.now() - t0
				);
				return hwDescription;
			}
			const swConfig = await resolveSupportedEncoderConfig({
				codec: settings.codec,
				width: settings.width,
				height: settings.height,
				bitrate: settings.bitrate,
				fps,
				hardwareAcceleration: 'prefer-software'
			});
			markHardwareEncoderFailed(
				settings.codec,
				settings.width,
				settings.height,
				fps,
				swConfig,
				settings.bitrate,
				'probe-failed'
			);
			if (swConfig) return describeDirectEncoder(swConfig, fps);
		}
	}
	if (settings.encoderConfig && typeof VideoEncoder !== 'undefined') {
		return describeDirectEncoder(settings.encoderConfig, fps);
	}
	const { width, height } = settings;
	let config: VideoDecoderConfig | undefined;
	const { output, source } = await openPacketEncoder(settings, fps, (_packet, meta) => {
		config ??= meta?.decoderConfig;
	});
	const picture = new VideoFrame(new Uint8Array(planarByteLength(width, height)).fill(128), {
		format: 'I420',
		codedWidth: width,
		codedHeight: height,
		timestamp: 0,
		colorSpace: VIDEO_COLOR_SPACE
	});
	const sample = new VideoSample(picture, { timestamp: 0, duration: 1 / fps });
	try {
		await source.add(sample);
		await output.finalize();
	} catch {
		await output.cancel().catch(() => undefined);
		return null;
	} finally {
		sample.close();
	}
	return config ? descriptionBytes(config) : null;
}

export function descriptionBytes({ description }: VideoDecoderConfig): Uint8Array | null {
	if (!description) return null;
	return ArrayBuffer.isView(description)
		? new Uint8Array(description.buffer, description.byteOffset, description.byteLength).slice()
		: new Uint8Array(description).slice();
}

/** Composes and encodes segments of one video, or copies them. Open sources stay open between. */
export class TimelineSegmentRenderer {
	private renderer: TimelineFrameRenderer | null = null;
	private readonly useGpuRing: boolean;
	private readonly fps: number;
	private readonly fromMemory: Promise<boolean>;
	private readonly directPassthrough: boolean;
	private readonly joiner: StreamJoiner | null;
	private splicer: SegmentSplicer | null = null;
	private damager: DamageSegmentEncoder | null = null;
	private persistentEncoder: DirectPacketEncoder | null = null;
	private readonly spliceInputs: Input[] = [];
	private readonly spliceTracks = new Map<string, Promise<InputVideoTrack | null>>();
	private overlayIndex: ActiveItemsIndex | null = null;

	constructor(
		private readonly project: Project,
		private readonly settings: VideoSegmentSettings
	) {
		this.fps = project.metadata.fps;
		this.joiner = settings.join ? new StreamJoiner(settings.join) : null;
		this.directPassthrough = projectCanBypassCanvas(project, {
			width: settings.width,
			height: settings.height,
			startFrame: settings.startFrame,
			endFrame: projectOutputDurationFrames(project),
			burnSubtitles: settings.burnSubtitles
		});
		// Honor the execution plan's composition mode first; fall back to join/hardware hints only
		// when a caller builds TimelineSegmentRenderer without an explicit plan.
		const evenSize = settings.width % 2 === 0 && settings.height % 2 === 0;
		this.fromMemory =
			settings.composition === 'memory'
				? Promise.resolve(evenSize)
				: settings.composition === 'gpu'
					? Promise.resolve(false)
					: this.joiner
						? Promise.resolve(true)
						: settings.hardwareEncode !== undefined
							? Promise.resolve(!settings.hardwareEncode && evenSize)
							: encodesFromMemory(settings);
		this.useGpuRing =
			!this.directPassthrough &&
			(settings.composition === 'gpu' ||
				(settings.composition === undefined && !this.joiner && settings.hardwareEncode === true));
	}

	private ensureRenderer(): TimelineFrameRenderer {
		if (!this.renderer) {
			this.renderer = new TimelineFrameRenderer(this.project, {
				...this.settings,
				opaque: true,
				gpuRingSlots: this.useGpuRing ? 8 : 0,
				decoderHardwareAcceleration: this.settings.decoderHardwareAcceleration,
				directGpuFrame: this.useGpuRing
			});
		}
		return this.renderer;
	}

	private ensureOverlayIndex(): ActiveItemsIndex {
		if (!this.overlayIndex) {
			const items = this.project.timeline?.items ?? [];
			const tracks = this.project.timeline?.tracks ?? [];
			const visual = paintOrder(items, tracks).filter(
				(item) =>
					item.type === 'video' ||
					item.type === 'image' ||
					item.type === 'lottie' ||
					item.type === 'text' ||
					item.type === 'shape' ||
					item.type === 'background' ||
					item.type === 'composition' ||
					(this.settings.burnSubtitles && item.type === 'subtitle')
			);
			this.overlayIndex = new ActiveItemsIndex(visual);
		}
		return this.overlayIndex;
	}

	private spliceTrackOf(mediaId: string): Promise<InputVideoTrack | null> {
		if (this.renderer) return this.renderer.videoTrack(mediaId);
		let pending = this.spliceTracks.get(mediaId);
		if (!pending) {
			pending = (async () => {
				const media = mediaPool.get(mediaId);
				if (!media) return null;
				const blob = await resolveMediaBlob(media);
				const input = new Input({
					source: blockSource(blob),
					formats: ALL_FORMATS
				});
				this.spliceInputs.push(input);
				return input.getPrimaryVideoTrack();
			})();
			this.spliceTracks.set(mediaId, pending);
		}
		return pending;
	}

	private spliceReader(): SpliceSourceReader {
		return {
			videoTrack: (mediaId) => this.spliceTrackOf(mediaId),
			coverPatches: (frame, clipId) => {
				if (!this.renderer && this.ensureOverlayIndex().visibleAbove(frame, clipId).length === 0) {
					return Promise.resolve([]);
				}
				return this.ensureRenderer().coverPatches(frame, clipId);
			},
			recyclePatches: (patches) => {
				this.renderer?.recyclePatches(patches);
			}
		};
	}

	async encode(
		segment: VideoSegment,
		onFrame: () => void,
		signal?: AbortSignal
	): Promise<EncodedVideoSegment> {
		const { joiner } = this;
		if (segment.splice && joiner) {
			let copied = 0;
			try {
				return await this.copy(
					segment,
					segment.splice,
					joiner,
					() => {
						copied++;
						onFrame();
					},
					signal
				);
			} catch (error) {
				if (isAbortError(error)) throw error;
				if (this.settings.copyOnly) {
					// Hand back to an encoding worker instead of opening an extra encoder session here.
					throw new Error(
						`${SPLICE_FALLBACK_TO_ENCODER}${error instanceof Error ? error.message : String(error)}`
					);
				}
				// Whatever went wrong with copying, rendering is always correct. Frames that were already reported are not counted again.
				return await this.render(
					segment,
					() => {
						if (copied > 0) copied--;
						else onFrame();
					},
					signal
				);
			}
		}
		if (segment.damage && joiner) {
			let done = 0;
			try {
				const encoded = await this.encodeDamage(
					segment,
					segment.damage,
					joiner,
					() => {
						done++;
						onFrame();
					},
					signal
				);
				if (encoded) return encoded;
			} catch (error) {
				if (isAbortError(error)) throw error;
				if (error instanceof Error && error.message.startsWith(SPLICE_FAILED)) throw error;
			}
			return await this.render(
				segment,
				() => {
					if (done > 0) done--;
					else onFrame();
				},
				signal
			);
		}
		return this.render(segment, onFrame, signal);
	}

	private async encodeDamage(
		segment: VideoSegment,
		mode: DamageMode,
		joiner: StreamJoiner,
		onFrame: () => void,
		signal?: AbortSignal
	): Promise<EncodedVideoSegment | null> {
		this.splicer?.release();
		if (!this.damager) {
			const { DamageSegmentEncoder } = await import('./damage-segment');
			this.damager = new DamageSegmentEncoder(
				this.project,
				this.settings,
				joiner,
				this.ensureRenderer(),
				this.fps,
				{
					acquire: () => this.acquirePersistentEncoder(),
					invalidate: (encoder) => {
						encoder.close();
						if (this.persistentEncoder === encoder) this.persistentEncoder = null;
					}
				}
			);
		}
		const fromMemory = await this.fromMemory;
		return this.damager.encode(segment, mode, fromMemory, onFrame, signal);
	}

	private async copy(
		segment: VideoSegment,
		stretch: SpliceStretch,
		joiner: StreamJoiner,
		onFrame: () => void,
		signal?: AbortSignal
	): Promise<EncodedVideoSegment> {
		this.damager?.release();
		this.renderer?.releaseDecoders();
		if (!this.splicer) {
			// Loaded here because it can fail, and rendering must not need it.
			const { SegmentSplicer } = await import('./splice-segment');
			const { startFrame } = this.settings;
			this.splicer = new SegmentSplicer(joiner, this.spliceReader(), this.fps, startFrame);
		}
		const copied = await this.splicer.splice(segment, stretch, onFrame, signal);
		const timing = emptySegmentTimingStats();
		timing.copiedFrames = Math.max(0, segment.frameCount - copied.encodedFrames);
		return { ...copied, timing };
	}

	private acquirePersistentEncoder(): DirectPacketEncoder {
		if (this.persistentEncoder?.isUsable) return this.persistentEncoder;
		this.persistentEncoder?.close();
		const config = this.settings.encoderConfig!;
		const isHardware =
			this.settings.hardwareEncode === true || config.hardwareAcceleration === 'prefer-hardware';
		const maxInFlight = this.settings.maxInFlight ?? (isHardware ? 6 : 4);
		this.persistentEncoder = new DirectPacketEncoder(config, {
			fps: this.fps,
			keyFrameSeconds: KEY_FRAME_SECONDS,
			maxInFlight,
			isHardware
		});
		return this.persistentEncoder;
	}

	private async render(
		segment: VideoSegment,
		onFrame: () => void,
		signal?: AbortSignal
	): Promise<EncodedVideoSegment> {
		// A decoder and an encoder take its place in memory.
		this.splicer?.release();
		this.damager?.release();
		const renderer = this.ensureRenderer();
		const { fps } = this;
		const { firstFrame, frameCount } = segment;
		// The encoder puts key frames at whole intervals, so the segment itself starts at one.
		const start = KEY_FRAME_SECONDS;
		if (this.settings.encoderConfig && typeof VideoEncoder !== 'undefined') {
			const encoder = this.acquirePersistentEncoder();
			try {
				const fromMemory = await this.fromMemory;
				renderer.expectUntil(this.settings.startFrame + firstFrame + frameCount - 1);
				encoder.beginSegment(firstFrame);
				let decodeAndComposeMs = 0;
				const warmUp = segment.warmUpFrames ?? 0;
				for (let frame = -warmUp; frame < frameCount; frame++) {
					throwIfAborted(signal);
					const timelineFrame = this.settings.startFrame + firstFrame + frame;
					const tCompose = performance.now();
					let picture: VideoFrame | OffscreenCanvas;
					let kind: DirectFrameKind;
					if (fromMemory) {
						const rendered = await renderer.renderPictureWithKind(timelineFrame);
						picture = rendered.frame;
						kind = rendered.kind;
					} else if (this.directPassthrough) {
						const rendered = await renderer.renderDirectVideoFrame(timelineFrame);
						picture = rendered.frame;
						kind = rendered.kind;
					} else {
						picture = await renderer.renderGpuFrame(timelineFrame);
						kind = 'gpu';
					}
					decodeAndComposeMs += performance.now() - tCompose;
					try {
						await encoder.addSegmentFrame(picture, frame, frame === -warmUp, kind);
					} finally {
						if (picture instanceof VideoFrame) picture.close();
					}
					if (frame >= 0) onFrame();
				}
				throwIfAborted(signal);
				const { decoderConfig, packets, stats } = await encoder.flushSegment(decodeAndComposeMs);
				const encoded: EncodedVideoSegment = {
					index: segment.index,
					encodedFrames: frameCount,
					decoderConfig,
					packets,
					timing: stats
				};
				return this.joiner && !this.settings.deferJoin
					? joinEncodedSegment(encoded, this.joiner, this.settings.join!)
					: encoded;
			} catch (error) {
				encoder.close();
				if (this.persistentEncoder === encoder) this.persistentEncoder = null;
				throw error;
			}
		}
		const packets: EncodedVideoSegment['packets'] = [];
		let decoderConfig: VideoDecoderConfig | undefined;
		const { output, source } = await openPacketEncoder(this.settings, fps, (packet, meta) => {
			decoderConfig ??= meta?.decoderConfig;
			const frame = Math.round((packet.timestamp - start) * fps);
			if (frame < 0) return;
			packets.push({
				data: packet.data.slice(),
				type: packet.type,
				timestamp: (firstFrame + frame) / fps,
				duration: packet.duration
			});
		});
		try {
			const fromMemory = await this.fromMemory;
			renderer.expectUntil(this.settings.startFrame + firstFrame + frameCount - 1);
			for (let frame = -(segment.warmUpFrames ?? 0); frame < frameCount; frame++) {
				throwIfAborted(signal);
				await encodeFrame(
					renderer,
					source,
					this.settings.startFrame + firstFrame + frame,
					start + frame / fps,
					fps,
					fromMemory
				);
				if (frame >= 0) onFrame();
			}
			throwIfAborted(signal);
			await output.finalize();
		} catch (error) {
			await output.cancel().catch(() => undefined);
			throw error;
		}
		if (!decoderConfig) throw new Error('The video encoder produced no stream settings.');
		const encoded = {
			index: segment.index,
			encodedFrames: frameCount,
			decoderConfig,
			packets
		};
		return this.joiner && !this.settings.deferJoin
			? joinEncodedSegment(encoded, this.joiner, this.settings.join!)
			: encoded;
	}

	dispose(): void {
		this.persistentEncoder?.close();
		this.persistentEncoder = null;
		this.splicer?.release();
		this.damager?.release();
		this.renderer?.dispose();
		this.renderer = null;
		for (const input of this.spliceInputs) input.dispose?.();
		this.spliceInputs.length = 0;
		this.spliceTracks.clear();
	}
}

/** Makes an encoded segment part of the stream the copied segments belong to. */
export function joinEncodedSegment(
	segment: EncodedVideoSegment,
	joiner: StreamJoiner,
	join: readonly Uint8Array[],
	joinNumber = segment.index
): EncodedVideoSegment {
	if (!sameBytes(descriptionBytes(segment.decoderConfig), join[ENCODER_INPUT]!))
		throw new Error(`${SPLICE_FAILED}encoder-settings-differ`);
	const state = createJoinState(joinNumber);
	try {
		return {
			...segment,
			joined: true,
			decoderConfig: joinedDecoderConfig(joiner),
			packets: segment.packets.map((packet) => ({
				...packet,
				data: new Uint8Array(joiner.rewritePacket(packet.data, ENCODER_INPUT, state))
			}))
		};
	} catch (error) {
		throw new Error(`${SPLICE_FAILED}${error instanceof Error ? error.message : String(error)}`);
	}
}

/** Compose and encode every frame here, in one pass of one encoder. */
async function renderFrames(job: VideoSegmentJob, destination: VideoSampleSource): Promise<void> {
	// Canvas text never loads CSS fonts itself; the first frame must not use the fallback.
	await loadTextFonts(job.project);
	const fromMemory = await encodesFromMemory(job.settings);
	const renderer = new TimelineFrameRenderer(job.project, {
		...job.settings,
		opaque: true
	});
	renderer.expectUntil(job.settings.startFrame + job.totalFrames - 1);
	try {
		for (let frame = 0; frame < job.totalFrames; frame++) {
			throwIfAborted(job.signal);
			await encodeFrame(
				renderer,
				destination,
				job.settings.startFrame + frame,
				frame / job.project.metadata.fps,
				job.project.metadata.fps,
				fromMemory
			);
			job.onProgress(frame + 1);
		}
	} finally {
		renderer.dispose();
	}
}

/** Write segments encoded elsewhere as one stream. Gives the number of frames they encoded. */
async function writeSegments(
	segments: AsyncIterable<EncodedVideoSegment>,
	destination: EncodedVideoPacketSource
): Promise<number> {
	let sequence = 0;
	let encoded = 0;
	for await (const { packets, decoderConfig, encodedFrames } of segments) {
		encoded += encodedFrames;
		for (const { data, type, timestamp, duration } of packets) {
			await destination.add(
				new EncodedPacket(data, type, timestamp, duration, sequence),
				sequence === 0 ? { decoderConfig } : undefined
			);
			sequence++;
		}
	}
	return encoded;
}

interface VideoTrackWriter {
	source: VideoSampleSource | EncodedVideoPacketSource;
	/** Fills the track and gives the number of encoded frames. The file must have started. */
	write: () => Promise<number>;
}

function createVideoTrack(
	job: VideoSegmentJob,
	encodeSegments: VideoSegmentEncoder | undefined
): VideoTrackWriter {
	const { codec, bitrate } = job.settings;
	if (encodeSegments) {
		const source = new EncodedVideoPacketSource(codec);
		return { source, write: () => writeSegments(encodeSegments(job), source) };
	}
	const source = new VideoSampleSource(videoEncoding(codec, bitrate));
	return {
		source,
		write: () => renderFrames(job, source).then(() => job.totalFrames)
	};
}

/** Render the full timeline without choosing where the resulting bytes are stored. */
export async function renderMultiTrackVideoArtifact(
	project: Project,
	options: RenderExportOptions = {}
): Promise<RenderedExportArtifact> {
	const fps = project.metadata.fps;
	const width = options.width ?? project.metadata.width;
	const height = options.height ?? project.metadata.height;
	const timeline = project.timeline;
	const items = timeline?.items ?? [];
	if (items.length === 0) throw new Error('This timeline has nothing to render.');
	const tracks = timeline?.tracks ?? [];
	const fullDuration = projectOutputDurationFrames(project);
	const startFrame = Math.max(0, Math.floor(options.range?.startFrame ?? 0));
	const endFrame = Math.min(fullDuration, Math.ceil(options.range?.endFrame ?? fullDuration));
	const totalFrames = Math.max(0, endFrame - startFrame);
	if (totalFrames === 0) throw new Error('The selected export range is empty.');

	report(options, 'preparing', 0, totalFrames);
	let fallbackReason: string | undefined;
	if (options.plan && options.plan.kind !== 'render') {
		try {
			return await executeInstantPlan(project, options.plan, options);
		} catch (error) {
			if (isAbortError(error)) throw error;
			// Source files can change after the plan was made. A render remains correct.
			fallbackReason =
				error instanceof PacketCopyError ? `instant-${error.code}` : 'instant-failed';
		}
	}

	const mixEntries = timelineMixEntries(project, startFrame, endFrame);
	report(options, 'mixing', 0, totalFrames);
	// Mixing is now streaming via bounded windows; report mixing as we feed windows during encoding.
	const hasAudio = mixEntries.length > 0;
	const audioDurationSeconds = hasAudio ? mixDurationSeconds(mixEntries) : 0;
	report(options, 'rendering', 0, totalFrames);

	const format = options.format ?? 'webm';
	const outputFormat = outputFormatFor(format);
	const requestedCodec = options.codec ?? defaultVideoCodec(format);
	const supportedCodecs = supportedExportVideoCodecs(format);
	if (!supportedCodecs.includes(requestedCodec)) {
		throw new Error(`${requestedCodec} cannot be stored in ${format.toUpperCase()}.`);
	}
	const bitrate = renderVideoBitrate({
		quality: options.quality ?? 'standard',
		width,
		height,
		startFrame,
		endFrame,
		items,
		media: mediaPool.mediaList
	});
	const resolvedEncoder = await resolveSegmentEncoder(requestedCodec, supportedCodecs, {
		width,
		height,
		bitrate,
		fps
	});
	if (!resolvedEncoder) {
		throw new Error(`This browser cannot encode video for ${format.toUpperCase()}.`);
	}
	const { codec } = resolvedEncoder;
	const artifactTarget = await createExportTarget(
		`${safeExportName(project.name)}.${format}`,
		outputFormat.mimeType,
		options
	);
	const output = new Output({
		format: outputFormat,
		target: artifactTarget.target
	});
	const requestedSubtitleMode =
		options.subtitleMode ?? (options.burnSubtitles === false ? 'none' : 'burn');
	const subtitleMode = resolveSubtitleMode(requestedSubtitleMode, format);
	let settings: VideoSegmentSettings = {
		format,
		codec,
		bitrate,
		width,
		height,
		startFrame,
		burnSubtitles: subtitleMode === 'burn',
		quality: options.quality ?? 'standard',
		encoderConfig: resolvedEncoder.encoderConfig ?? undefined,
		hardwareEncode: resolvedEncoder.hardware
	};
	const mediaList = mediaPool.mediaList;
	const cores = globalThis.navigator?.hardwareConcurrency ?? 4;
	// SAFETY: Chromium reports deviceMemory; elsewhere it is absent and only cores count.
	const { deviceMemory } = (globalThis.navigator ?? {}) as Navigator & {
		deviceMemory?: number;
	};
	const probeInput = {
		codec,
		width,
		height,
		bitrate,
		fps,
		cores,
		memoryGb: deviceMemory
	};
	const videoSources = mediaList.filter((entry) => entry.mimeType.startsWith('video/'));
	const sourcePixels = Math.max(0, ...videoSources.map((entry) => entry.width * entry.height));
	const effects = inspectProjectEffects(project, width, height);
	const applyCachedPlan = (
		caps: Awaited<ReturnType<typeof getCachedHardwareCapabilities>> | null | undefined,
		hasSplices: boolean
	): void => {
		if (caps) {
			const hwPlan = chooseExportExecutionPlan(caps, {
				codec,
				width,
				height,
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
		} else {
			settings = {
				...settings,
				composition: inferCompositionBeforeProbe({
					hardwareEncode: settings.hardwareEncode === true,
					width,
					height,
					hasSplices,
					hasPlanarEffects: effects.hasPlanarEffects,
					hasCanvasOnlyEffects: effects.hasCanvasOnlyEffects
				})
			};
		}
	};

	const preCachedCaps = await getCachedHardwareCapabilities(probeInput)?.catch(() => null);
	if (preCachedCaps) applyCachedPlan(preCachedCaps, false);

	let described: Promise<Uint8Array | null> | null = null;
	const describe = (): Promise<Uint8Array | null> => (described ??= describeEncoder(settings, fps));
	const splices =
		options.encodeSegments && options.copyPictures !== false
			? await prepareSplices({
					project,
					media: mediaList,
					settings,
					quality: options.quality ?? 'standard',
					totalFrames,
					describeEncoder: describe,
					signal: options.signal
				})
			: null;
	const hasSplices = splices?.pieces.some((piece) => piece.splice !== undefined) ?? false;
	const postSpliceCaps =
		(await getCachedHardwareCapabilities(probeInput)?.catch(() => null)) ?? preCachedCaps;
	applyCachedPlan(postSpliceCaps, hasSplices);

	let plannedJob: DamageJob | null =
		options.encodeSegments && options.copyPictures !== false
			? await prepareDamageJob({
					project,
					media: mediaList,
					settings,
					quality: options.quality ?? 'standard',
					totalFrames,
					existing: splices,
					describeEncoder: describe
				})
			: splices;
	// If describeEncoder discovered a broken hardware driver during damage planning, switch
	// cleanly to software settings and re-plan damage (no extra I/O since describe is cached).
	if (options.encodeSegments && options.copyPictures !== false && settings.hardwareEncode) {
		const postDamageCaps = await getCachedHardwareCapabilities(probeInput)?.catch(() => null);
		if (postDamageCaps && !postDamageCaps.hwSupported) {
			applyCachedPlan(postDamageCaps, hasSplices);
			described = null;
			plannedJob = await prepareDamageJob({
				project,
				media: mediaList,
				settings,
				quality: options.quality ?? 'standard',
				totalFrames,
				existing: splices,
				describeEncoder: describe
			});
		}
	}
	const videoTrack = createVideoTrack(
		{
			project,
			settings: {
				...settings,
				join: plannedJob?.join,
				partialInput: plannedJob?.partialInput
			},
			pieces: plannedJob?.pieces,
			totalFrames,
			signal: options.signal,
			onProgress: (framesDone) => report(options, 'rendering', framesDone, totalFrames)
		},
		options.encodeSegments
	);
	output.addVideoTrack(videoTrack.source, { frameRate: fps });
	let subtitleSource: TextSubtitleSource | null = null;
	if (subtitleMode === 'embedded') {
		subtitleSource = new TextSubtitleSource('webvtt');
		output.addSubtitleTrack(subtitleSource);
	}

	const audioCodec = defaultAudioCodecFor(format);
	const audioSource = hasAudio ? new EncodedAudioPacketSource(audioCodec) : null;
	if (audioSource) output.addAudioTrack(audioSource);

	try {
		await output.start();
		if (subtitleSource) {
			await subtitleSource.add(exportCaptionFile(items, fps, 'vtt', startFrame, endFrame));
			subtitleSource.close();
		}
	} catch (error) {
		try {
			if (output.state === 'started') await output.cancel();
		} catch {
			// The original start or subtitle failure matters more than cancel errors.
		}
		await artifactTarget.discard();
		throw error;
	}

	// A picture that fails must not leave the sound running.
	const audioAbort = new AbortController();
	const audioSignal = options.signal
		? AbortSignal.any([options.signal, audioAbort.signal])
		: audioAbort.signal;
	async function runFeed(): Promise<void> {
		if (!audioSource) return;
		try {
			// Sound encodes beside the frames, so the frames alone report progress.
			await writeAudioParts(
				(options.encodeAudio ?? encodeMixedAudio)(
					{
						entries: mixEntries,
						durationSeconds: audioDurationSeconds,
						codec: audioCodec,
						bitrate: MIX_AUDIO_BITRATE
					},
					audioSignal
				),
				audioSource
			);
		} finally {
			audioSource.close();
		}
	}
	const finishAudio = startProfileSpan('Video audio', 'Mix and encode');
	const feedTask = runFeed().finally(finishAudio);
	feedTask.catch(() => undefined);

	let encodedFrames = totalFrames;
	try {
		const writeVideo = async (): Promise<void> => {
			encodedFrames = await videoTrack.write();
			videoTrack.source.close();
			report(options, 'encoding', totalFrames, totalFrames);
		};
		// Whichever fails first ends the export, rather than after the other has finished.
		await Promise.all([writeVideo(), feedTask]);
		report(options, 'finalizing', totalFrames, totalFrames);
		const finishFinalize = startProfileSpan('Export', 'Finalize');
		const tFinalize = performance.now();
		await output.finalize().finally(() => {
			options.onFinalizeTiming?.(performance.now() - tFinalize);
			finishFinalize?.();
		});
	} catch (error) {
		audioAbort.abort();
		try {
			if (output.state === 'started') await output.cancel();
		} catch {
			// The original failure below matters more than cancel errors.
		}
		await artifactTarget.discard();
		throw error;
	}

	return {
		fileName: artifactTarget.fileName,
		relPath: artifactTarget.relPath,
		blob: await artifactTarget.finish(),
		sidecar: subtitleMode === 'sidecar' ? sidecarFor(project, startFrame, endFrame) : undefined,
		discard: artifactTarget.discard,
		renderPath: 'render',
		fallbackReason,
		reencodedSeconds: encodedFrames / fps
	};
}

function safeExportName(name: string): string {
	return name.replace(/[\\/:*?"<>|]+/g, '_');
}

function sidecarFor(
	project: Project,
	startFrame: number,
	endFrame: number
): RenderedExportArtifact['sidecar'] {
	const srt = exportCaptionFile(
		project.timeline?.items ?? [],
		project.metadata.fps,
		'srt',
		startFrame,
		endFrame
	);
	if (!srt) return undefined;
	return {
		fileName: `${safeExportName(project.name)}.srt`,
		blob: new Blob([srt], { type: 'application/x-subrip' })
	};
}

export function timelineMixEntries(
	project: Project,
	startFrame: number,
	endFrame: number
): MixEntry[] {
	const timeline = project.timeline;
	const fps = project.metadata.fps;
	return entriesWithAudioSources(
		sliceMixEntries(
			applyMixEntryGain(
				planNestedMixdown(
					timeline?.items ?? [],
					timeline?.tracks ?? [],
					fps,
					timeline?.transitions ?? [],
					timeline?.compositions ?? [],
					new Set(),
					timeline?.busAudioEq
				),
				masterBusGain(timeline)
			),
			startFrame / fps,
			endFrame / fps
		)
	);
}

/** Copy the plan's packet ranges into one file; only an instant-video plan encodes, and only audio. */
async function executeInstantPlan(
	project: Project,
	plan: InstantPlan,
	options: Pick<RenderExportOptions, 'encodeAudio' | 'projectId' | 'signal' | 'onProgress'>
): Promise<RenderedExportArtifact> {
	const fps = project.metadata.fps;
	const totalFrames = plan.endFrame - plan.startFrame;
	const sources = new Map<string, PacketCopySource>();
	for (const part of plan.parts) {
		const media = mediaPool.get(part.mediaId);
		if (!media) throw new PacketCopyError('track-missing', 'A planned source is not loaded.');
		sources.set(part.mediaId, {
			open: async () => new BlobSource(await resolveMediaBlob(media, { signal: options.signal }))
		});
	}
	const format = createOutputFormat(plan.format);
	const artifactTarget = await createExportTarget(
		`${safeExportName(project.name)}.${plan.format}`,
		format.mimeType,
		options
	);
	const encodesAudio = plan.audioPlan.mode === 'encode' && plan.audioPlan.codec;
	const mixEntries = encodesAudio
		? timelineMixEntries(project, plan.startFrame, plan.endFrame)
		: [];
	const isVideo = plan.videoCodec !== undefined;
	const items = project.timeline?.items ?? [];
	try {
		await copyPackets({
			format: plan.format,
			target: artifactTarget.target,
			sources,
			parts: plan.parts.map((part) => ({
				sourceId: part.mediaId,
				sourceStart: part.sourceStart,
				sourceEnd: part.sourceEnd,
				outputStart: part.outputStart
			})),
			video: isVideo,
			audio:
				encodesAudio && mixEntries.length > 0
					? {
							mode: 'encode',
							codec: plan.audioPlan.codec!,
							feed: async (destination, advance) => {
								await writeAudioParts(
									(options.encodeAudio ?? encodeMixedAudio)(
										{
											entries: mixEntries,
											durationSeconds: plan.durationSeconds,
											codec: plan.audioPlan.codec!,
											bitrate: MIX_AUDIO_BITRATE
										},
										options.signal
									),
									destination,
									advance
								);
							}
						}
					: plan.audioPlan.mode === 'copy'
						? { mode: 'copy' }
						: { mode: 'none' },
			frameRate: plan.frameRate,
			subtitles:
				plan.subtitleMode === 'embedded'
					? exportCaptionFile(items, fps, 'vtt', plan.startFrame, plan.endFrame)
					: undefined,
			signal: options.signal,
			onProgress: (progress) =>
				report(options, 'encoding', Math.round(progress * totalFrames), totalFrames)
		});
	} catch (error) {
		await artifactTarget.discard();
		throw error;
	}
	report(options, 'finalizing', totalFrames, totalFrames);
	return {
		fileName: artifactTarget.fileName,
		relPath: artifactTarget.relPath,
		blob: await artifactTarget.finish(),
		sidecar:
			plan.subtitleMode === 'sidecar'
				? sidecarFor(project, plan.startFrame, plan.endFrame)
				: undefined,
		discard: artifactTarget.discard,
		renderPath: plan.kind,
		reencodedSeconds: 0
	};
}

/** Render a timeline to bytes for internal caches without creating a user export. */
export async function renderMultiTrackVideoBlob(
	project: Project,
	options: RenderExportOptions = {}
): Promise<Blob> {
	return (await renderMultiTrackVideoArtifact(project, options)).blob;
}

/** Render the audible timeline mix to an in-memory artifact. */
export async function renderTimelineAudioArtifact(
	project: Project,
	options: AudioExportOptions
): Promise<RenderedExportArtifact> {
	const fps = project.metadata.fps;
	const items = project.timeline?.items ?? [];
	const tracks = project.timeline?.tracks ?? [];
	const fullDuration = projectOutputDurationFrames(project);
	const startFrame = Math.max(0, Math.floor(options.range?.startFrame ?? 0));
	const endFrame = Math.min(fullDuration, Math.ceil(options.range?.endFrame ?? fullDuration));
	const totalFrames = Math.max(0, endFrame - startFrame);
	let fallbackReason: string | undefined;
	if (options.plan?.kind === 'instant') {
		try {
			return await executeInstantPlan(project, options.plan, options);
		} catch (error) {
			if (isAbortError(error)) throw error;
			fallbackReason =
				error instanceof PacketCopyError ? `instant-${error.code}` : 'instant-failed';
		}
	}
	const entries = timelineMixEntries(project, startFrame, endFrame);
	if (entries.length === 0) throw new Error('The selected range has no audible clips.');
	report(options, 'preparing', 0, totalFrames);
	report(options, 'mixing', 0, totalFrames);
	const durationSeconds = totalFrames / fps;
	if (durationSeconds <= 0) throw new Error('The audio mix is empty.');
	const format = audioOutputFormatFor(options.format);
	const artifactTarget = await createExportTarget(
		`${safeExportName(project.name)}.${options.format}`,
		format.mimeType,
		options
	);
	const output = new Output({ format, target: artifactTarget.target });
	const codec = options.format === 'mp3' ? 'mp3' : options.format === 'aac' ? 'aac' : 'pcm-s16';
	const source = new EncodedAudioPacketSource(codec);
	output.addAudioTrack(source);
	try {
		await output.start();
		throwIfAborted(options.signal);
		report(options, 'encoding', 0, totalFrames);
		const packets = await writeAudioParts(
			(options.encodeAudio ?? encodeMixedAudio)(
				{
					entries,
					durationSeconds,
					codec,
					bitrate: options.format === 'wav' ? undefined : MIX_AUDIO_BITRATE
				},
				options.signal
			),
			source,
			(seconds) =>
				report(options, 'encoding', Math.min(totalFrames, Math.round(seconds * fps)), totalFrames)
		);
		if (packets === 0) throw new Error('The audio mix is empty.');
		source.close();
		report(options, 'finalizing', totalFrames, totalFrames);
		const finishFinalize = startProfileSpan('Export', 'Finalize');
		const tFinalize = performance.now();
		await output.finalize().finally(() => {
			options.onFinalizeTiming?.(performance.now() - tFinalize);
			finishFinalize?.();
		});
	} catch (error) {
		try {
			if (output.state === 'started') await output.cancel();
		} catch {
			// Keep the first failure.
		}
		await artifactTarget.discard();
		throw error;
	}
	return {
		fileName: artifactTarget.fileName,
		relPath: artifactTarget.relPath,
		blob: await artifactTarget.finish(),
		discard: artifactTarget.discard,
		renderPath: 'render',
		fallbackReason,
		reencodedSeconds: 0
	};
}

function outputFormatFor(format: NonNullable<RenderExportOptions['format']>): OutputFormat {
	switch (format) {
		case 'webm':
			return new WebMOutputFormat();
		case 'mp4':
			return new Mp4OutputFormat();
		case 'mov':
			return new MovOutputFormat();
		case 'mkv':
			return new MkvOutputFormat();
	}
}

export function supportedExportVideoCodecs(
	format: NonNullable<RenderExportOptions['format']>
): VideoCodec[] {
	return outputFormatFor(format)
		.getSupportedVideoCodecs()
		.filter((codec) => codec !== 'prores');
}

function defaultVideoCodec(format: NonNullable<RenderExportOptions['format']>): VideoCodec {
	return format === 'webm' ? 'vp9' : 'avc';
}

function resolveSubtitleMode(
	mode: NonNullable<RenderExportOptions['subtitleMode']>,
	format: NonNullable<RenderExportOptions['format']>
): NonNullable<RenderExportOptions['subtitleMode']> {
	if (mode === 'embedded' && format !== 'webm' && format !== 'mkv') return 'burn';
	return mode;
}

function audioOutputFormatFor(format: AudioExportOptions['format']): OutputFormat {
	switch (format) {
		case 'mp3':
			return new Mp3OutputFormat();
		case 'aac':
			return new AdtsOutputFormat();
		case 'wav':
			return new WavOutputFormat();
	}
}

function throwIfAborted(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
}
