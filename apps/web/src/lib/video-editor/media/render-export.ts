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
	AudioSample,
	AudioSampleSource,
	BlobSource,
	BufferTarget,
	EncodedPacket,
	EncodedVideoPacketSource,
	NullTarget,
	VideoSampleSink,
	canEncodeVideo,
	getFirstEncodableVideoCodec,
	Input,
	type InputVideoTrack,
	MkvOutputFormat,
	MovOutputFormat,
	Mp3OutputFormat,
	Mp4OutputFormat,
	Output,
	StreamTarget,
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
import { demoFrame } from '../demo/demo-frame.ts';
import { ItemRasterizer } from './item-rasterizer';
import { animatedFrameIndexForItem, isAnimatedImageMedia } from './animated-image-plan';
import { animatedImageCache } from './animated-image-client';
import type { AnimatedImageLease } from './animated-image-client';
import {
	CanvasStackCompositor,
	itemOpacity,
	type StackLayerSource,
	type StackTransitionParticipant
} from './canvas-stack-compositor';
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
	type MixEntry
} from './render-plan';
import { shapeMasksForTrack } from '../shapes/masks';
import { LottieFrameProvider, mapTimelineFrameToLottieFrame } from '../lottie/frame-provider';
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
import { ensureAudioEncoder } from './audio-encoders';
import { ensureProResDecoderForCodec } from './prores-decoder';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import {
	MIX_CHANNELS,
	MIX_SAMPLE_RATE,
	mixAudioWindows,
	mixDurationSeconds
} from '../audio/bounded-audio-mixer';
import { RenderDisposalGate } from './render-disposal';
import { ResilientVideoFrameDecoder } from './render-video-decoder';
import { isAbortError } from '@openpost/editor-shared/abort';
import { loadTextFonts } from '../typography/text-fonts.svelte';
import {
	KEY_FRAME_SECONDS,
	type EncodedVideoSegment,
	type VideoSegment,
	type VideoSegmentEncoder,
	type VideoSegmentJob,
	type VideoSegmentSettings
} from './render-segments';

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
	signal?: AbortSignal;
	onProgress?: (progress: RenderExportProgress) => void;
}

export interface AudioExportOptions {
	format: 'mp3' | 'aac' | 'wav';
	range?: { startFrame: number; endFrame: number };
	plan?: InstantPlan;
	signal?: AbortSignal;
	onProgress?: (progress: RenderExportProgress) => void;
}

const AUDIO_ENCODE_CHUNK_FRAMES = 48_000;
const EXPORT_STREAM_CHUNK_BYTES = 16 * 1024 * 1024;
const EXPORT_SCRATCH_DIRECTORY = 'openpost-export-scratch';
const EXPORT_SCRATCH_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MIX_AUDIO_BITRATE = 192_000;

interface ArtifactTarget {
	target: BufferTarget | StreamTarget;
	finish(): Promise<Blob>;
	discard(): Promise<void>;
}

async function pruneStaleExportScratch(directory: FileSystemDirectoryHandle): Promise<void> {
	const cutoff = Date.now() - EXPORT_SCRATCH_MAX_AGE_MS;
	try {
		for await (const [name, handle] of directory.entries()) {
			if (handle.kind !== 'file') continue;
			try {
				const file = await (await directory.getFileHandle(name)).getFile();
				if (file.lastModified < cutoff) await directory.removeEntry(name);
			} catch {
				// A concurrent export or maintenance pass may have changed this entry.
			}
		}
	} catch {
		// Scratch cleanup must not block a new export.
	}
}

async function createArtifactTarget(mimeType: string, extension: string): Promise<ArtifactTarget> {
	if (globalThis.navigator?.storage?.getDirectory) {
		let directory: FileSystemDirectoryHandle | null = null;
		let fileName = '';
		try {
			const root = await globalThis.navigator.storage.getDirectory();
			directory = await root.getDirectoryHandle(EXPORT_SCRATCH_DIRECTORY, {
				create: true
			});
			await pruneStaleExportScratch(directory);
			fileName = `${crypto.randomUUID()}.${extension}`;
			const handle = await directory.getFileHandle(fileName, { create: true });
			const writable = await handle.createWritable();
			let settled = false;
			const remove = async (): Promise<void> => {
				if (settled) return;
				settled = true;
				try {
					await directory!.removeEntry(fileName);
				} catch {
					// The browser may already have removed an aborted scratch file.
				}
			};
			return {
				target: new StreamTarget(writable, {
					chunked: true,
					chunkSize: EXPORT_STREAM_CHUNK_BYTES
				}),
				async finish() {
					const file = await handle.getFile();
					// Chromium keeps OPFS-backed Blob data lazy, so the file must outlive its
					// readers: saving the export discards it. The next export prunes files
					// left behind by a closed tab after the retention window.
					return file.slice(0, file.size, mimeType);
				},
				discard: remove
			};
		} catch {
			if (directory && fileName) {
				try {
					await directory.removeEntry(fileName);
				} catch {
					// OPFS initialization failed before a usable target existed.
				}
			}
		}
	}
	const target = new BufferTarget();
	return {
		target,
		async finish() {
			if (!target.buffer) throw new Error('Render produced no data.');
			return new Blob([target.buffer], { type: mimeType });
		},
		async discard() {}
	};
}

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
}

/** Shared full-resolution compositor used by export and still-frame capture. */
export class TimelineFrameRenderer {
	readonly canvas: OffscreenCanvas;
	private readonly compositionCanvas: OffscreenCanvas;
	private readonly width: number;
	private readonly height: number;
	private readonly backgroundColor: string | null;
	private readonly fps: number;
	private readonly orderedItems: TimelineItem[];
	private readonly transitions: PreparedTransition[];
	private readonly itemsById: Map<string, TimelineItem>;
	private readonly motionContext: AnimatedItemMotionContext;
	private readonly burnSubtitles: boolean;
	private readonly trackOrderById: Map<string, number>;
	private readonly adjustmentLayers: AdjustmentLayerScope[];
	private readonly videoTracks = new Map<string, Promise<InputVideoTrack | null>>();
	private readonly decoders = new Map<string, ResilientVideoFrameDecoder>();
	private readonly activeDecoders = new Set<string>();
	private readonly imageCache = new Map<string, Promise<ImageBitmap>>();
	private readonly inputs: Input[] = [];
	private readonly stackCompositor: CanvasStackCompositor;
	private readonly itemRasterizer: ItemRasterizer;
	private readonly nestedRenderers = new Map<string, TimelineFrameRenderer>();
	private readonly activeNestedRenderers = new Set<string>();
	private readonly lottieProvider = new LottieFrameProvider();
	private readonly lottieBlobs = new Map<string, Blob>();
	private readonly lottieSpecs = new Map<string, Promise<LottieRenderSpec>>();
	private readonly disposal = new RenderDisposalGate(() => this.disposeResources());
	private renderTail: Promise<void> = Promise.resolve();
	private pendingRenders = 0;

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
		this.stackCompositor = new CanvasStackCompositor(this.compositionCanvas, true, {
			referenceSize: {
				width: project.metadata.width,
				height: project.metadata.height
			}
		});
		this.backgroundColor =
			options.backgroundColor !== undefined
				? options.backgroundColor
				: (project.metadata.backgroundColor ?? '#000000');
		this.fps = project.metadata.fps;
		this.itemRasterizer = new ItemRasterizer(this.width, this.height, this.fps);
		const items = project.timeline?.items ?? [];
		this.motionContext = {
			fps: this.fps,
			frameWidth: project.metadata.width,
			frameHeight: project.metadata.height,
			items,
			itemById: new Map(items.map((item) => [item.id, item]))
		};
		const tracks = project.timeline?.tracks ?? [];
		this.trackOrderById = new Map(tracks.map((track) => [track.id, track.order]));
		this.adjustmentLayers = collectAdjustmentLayers(items, tracks);
		this.burnSubtitles = options.burnSubtitles ?? true;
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
		this.transitions = prepareTransitionBlends(project.timeline?.transitions ?? [], this.itemsById);
	}

	private async openVideoTrack(
		mediaId: string,
		videoStreamIndex?: number
	): Promise<InputVideoTrack | null> {
		const media = mediaPool.get(mediaId);
		if (!media) return null;
		const blob = await resolveMediaBlob(media);
		const input = new Input({
			source: new BlobSource(blob),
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

	private async getDecoder(item: TimelineItem): Promise<ResilientVideoFrameDecoder | null> {
		const mediaId = item.mediaId;
		if (!mediaId) return null;
		this.activeDecoders.add(item.id);
		// One decoder track per media stream: clips may show different video streams of a file.
		const trackKey =
			item.videoStreamIndex === undefined ? mediaId : `${mediaId}~v${item.videoStreamIndex}`;
		let track = this.videoTracks.get(trackKey);
		if (!track) {
			track = this.openVideoTrack(mediaId, item.videoStreamIndex);
			this.videoTracks.set(trackKey, track);
		}
		const videoTrack = await track;
		if (!videoTrack) return null;
		const existing = this.decoders.get(item.id);
		if (existing) return existing;
		// Clips sharing a source can play different times simultaneously, including in a transition.
		const decoder = new ResilientVideoFrameDecoder(
			(hardwareAcceleration) => new VideoSampleSink(videoTrack, { hardwareAcceleration }),
			{
				width: this.width,
				height: this.height,
				preserveSource: item.demo?.role === 'screen',
				reverse: item.isReversed
			}
		);
		this.decoders.set(item.id, decoder);
		return decoder;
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

	private *sourceTimestampsAfter(item: TimelineItem, frame: number): Generator<number> {
		for (let nextFrame = frame + 1; nextFrame < item.from + item.durationInFrames; nextFrame++) {
			yield frameToSourceSeconds(item, nextFrame, this.fps);
		}
	}

	private async sourceForItem(
		resolvedItem: TimelineItem,
		originalItem: TimelineItem,
		frame: number,
		animatedFrames: Map<string, Promise<AnimatedImageLease>>
	): Promise<StackLayerSource | null> {
		if (resolvedItem.type === 'background') return null;
		if (
			resolvedItem.type === 'subtitle' ||
			resolvedItem.type === 'text' ||
			resolvedItem.type === 'shape'
		) {
			const source = this.itemRasterizer.render(resolvedItem, frame);
			return source
				? {
						...source,
						referenceSize: {
							width: (source.width * this.project.metadata.width) / this.width,
							height: (source.height * this.project.metadata.height) / this.height
						}
					}
				: null;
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
			const source = await renderer.render(nestedFrame);
			return { source, width: composition.width, height: composition.height };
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
			const source = await this.lottieProvider.source(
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
			const wrapped = await decoder.getFrame(
				frameToSourceSeconds(originalItem, frame, this.fps),
				originalItem.isReversed ? this.sourceTimestampsAfter(originalItem, frame) : undefined
			);
			return wrapped
				? {
						source: wrapped.source,
						width: wrapped.width,
						height: wrapped.height,
						referenceSize: wrapped.referenceSize
					}
				: null;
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
			pendingBitmap = resolveMediaBlob(media).then((blob) => createImageBitmap(blob));
			this.imageCache.set(resolvedItem.mediaId, pendingBitmap);
		}
		const bitmap = await pendingBitmap;
		return { source: bitmap, width: bitmap.width, height: bitmap.height };
	}

	render(frame: number): Promise<OffscreenCanvas> {
		this.pendingRenders++;
		const rendered = this.renderTail.then(async () => {
			try {
				const canvas = await this.renderActiveFrame(frame);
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

	private async renderActiveFrame(frame: number): Promise<OffscreenCanvas> {
		// Queued work must not open sources after disposal has been requested.
		this.disposal.enter();
		const finishProfile = startProfileSpan('Video compose', 'Frame');
		const animatedFrames = new Map<string, Promise<AnimatedImageLease>>();
		try {
			return await this.renderFrame(frame, animatedFrames);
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

	private async renderFrame(
		frame: number,
		animatedFrames: Map<string, Promise<AnimatedImageLease>>
	): Promise<OffscreenCanvas> {
		this.activeDecoders.clear();
		this.activeNestedRenderers.clear();
		this.stackCompositor.beginFrame(this.width, this.height, this.backgroundColor);
		const activeMasks = this.orderedItems
			.filter(
				(item) => item.type === 'shape' && item.isMask === true && isVisibleAtFrame(item, frame)
			)
			.map((item) =>
				scaleItemForCanvas(
					resolveAnimatedItemAt(item, frame, this.motionContext),
					this.width / this.project.metadata.width,
					this.height / this.project.metadata.height
				)
			);

		const blends = transitionBlendsAtFrame(this.transitions, frame);
		const resolveParticipant = async (
			item: TimelineItem
		): Promise<StackTransitionParticipant | null> => {
			const animatedItem = resolveAnimatedItemAt(item, frame, this.motionContext);
			const scaled = scaleItemForCanvas(
				{
					...animatedItem,
					effects: effectsForItemAtFrame(
						animatedItem,
						this.trackOrderById.get(item.trackId) ?? 0,
						this.adjustmentLayers,
						frame
					)
				},
				this.width / this.project.metadata.width,
				this.height / this.project.metadata.height
			);
			const resolvedItem = demoFrame(scaled, {
				width: this.width,
				height: this.height,
				fps: this.fps,
				frame,
				tracks: this.project.timeline?.pointerTracks,
				items: this.orderedItems,
				resolve: (i) =>
					scaleItemForCanvas(
						resolveAnimatedItemAt(i, frame, this.motionContext),
						this.width / this.project.metadata.width,
						this.height / this.project.metadata.height
					)
			});
			const source = await this.sourceForItem(resolvedItem, item, frame, animatedFrames);
			if (!source && resolvedItem.type !== 'background') return null;
			return {
				source,
				item: resolvedItem,
				alpha:
					itemOpacity(resolvedItem) * visualClipFadeOpacityAtFrame(resolvedItem, frame, this.fps),
				masks: shapeMasksForTrack(
					activeMasks,
					this.trackOrderById.get(item.trackId) ?? 0,
					this.trackOrderById
				)
			};
		};
		const renderedTransitions = new Set<string>();
		for (const item of this.orderedItems) {
			if (item.type === 'shape' && item.isMask === true) continue;
			const blend = blends.get(item.id);
			if (!isVisibleAtFrame(item, frame) && !blend) continue;
			if (blend) {
				if (renderedTransitions.has(blend.transition.id)) continue;
				const outgoingItem = this.itemsById.get(blend.outgoingId);
				const incomingItem = this.itemsById.get(blend.incomingId);
				if (!outgoingItem || !incomingItem) continue;
				const [outgoing, incoming] = await Promise.all([
					resolveParticipant(outgoingItem),
					resolveParticipant(incomingItem)
				]);
				if (!outgoing || !incoming) {
					this.itemRasterizer.release();
					continue;
				}
				this.stackCompositor.compositeTransition(
					outgoing,
					incoming,
					blend.transition,
					blend.progress,
					frame / this.fps
				);
				this.itemRasterizer.release();
				renderedTransitions.add(blend.transition.id);
				continue;
			}
			const participant = await resolveParticipant(item);
			if (!participant || participant.alpha <= 0) {
				this.itemRasterizer.release();
				continue;
			}
			this.stackCompositor.compositeLayer(
				participant.source,
				participant.item,
				participant.alpha,
				frame / this.fps,
				participant.masks
			);
			this.itemRasterizer.release();
		}
		this.itemRasterizer.release();
		this.stackCompositor.applyOutputEffects(
			sequenceColorGradeEffectsAtFrame(this.adjustmentLayers, frame),
			frame / this.fps
		);

		this.stackCompositor.assertExactRender();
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
		return this.canvas;
	}

	dispose(): void {
		this.disposal.dispose();
	}

	private disposeResources(): void {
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
		this.lottieProvider.destroy();
		this.lottieBlobs.clear();
		this.lottieSpecs.clear();
		this.itemRasterizer.dispose();
		this.stackCompositor.dispose();
	}
}

export async function renderTimelineFrame(
	project: Project,
	frame: number,
	options: TimelineFrameRenderOptions = {}
): Promise<Blob> {
	const renderer = new TimelineFrameRenderer(project, options);
	try {
		await renderer.render(Math.max(0, Math.round(frame)));
		return await renderer.canvas.convertToBlob({ type: 'image/png' });
	} finally {
		renderer.dispose();
	}
}

function videoEncoding(codec: VideoCodec, bitrate: number): VideoEncodingConfig {
	return { codec, bitrate, keyFrameInterval: KEY_FRAME_SECONDS, latencyMode: 'quality' };
}

/** Compose one output frame and hand it to the encoder, waiting while the encoder is full. */
async function encodeFrame(
	renderer: TimelineFrameRenderer,
	destination: VideoSampleSource,
	startFrame: number,
	outputFrame: number,
	fps: number
): Promise<void> {
	const canvas = await renderer.render(startFrame + outputFrame);
	const sample = new VideoSample(canvas, { timestamp: outputFrame / fps, duration: 1 / fps });
	const finishEncode = startProfileSpan('Video encode', 'Submit frame');
	try {
		await destination.add(sample);
	} finally {
		sample.close();
		finishEncode?.();
	}
}

/**
 * An encoder's first frames look worse than the rest while it finds its settings. Each segment
 * therefore starts this many frames early and drops them, so nothing shows where segments meet.
 */
const WARM_UP_FRAMES = 15;

/** Composes and encodes segments of one video. Open sources stay open between segments. */
export class TimelineSegmentRenderer {
	private readonly renderer: TimelineFrameRenderer;
	private readonly fps: number;

	constructor(
		project: Project,
		private readonly settings: VideoSegmentSettings
	) {
		this.fps = project.metadata.fps;
		this.renderer = new TimelineFrameRenderer(project, settings);
	}

	async encode(segment: VideoSegment, onFrame: () => void): Promise<EncodedVideoSegment> {
		const { format, codec, bitrate, startFrame } = this.settings;
		const packets: EncodedVideoSegment['packets'] = [];
		const { firstFrame, frameCount } = segment;
		const keepFrom = (firstFrame - 0.5) / this.fps;
		let decoderConfig: VideoDecoderConfig | undefined;
		// The packets are what matters; the container around them is written once, by the caller.
		const output = new Output({ format: createOutputFormat(format), target: new NullTarget() });
		const source = new VideoSampleSource({
			...videoEncoding(codec, bitrate),
			onEncodedPacket: (packet, meta) => {
				decoderConfig ??= meta?.decoderConfig;
				if (packet.timestamp < keepFrom) return;
				packets.push({
					data: packet.data.slice(),
					type: packet.type,
					timestamp: packet.timestamp,
					duration: packet.duration
				});
			}
		});
		output.addVideoTrack(source, { frameRate: this.fps });
		await output.start();
		try {
			const warmUp = Math.min(firstFrame, WARM_UP_FRAMES);
			for (let frame = firstFrame - warmUp; frame < firstFrame + frameCount; frame++) {
				await encodeFrame(this.renderer, source, startFrame, frame, this.fps);
				if (frame >= firstFrame) onFrame();
			}
			await output.finalize();
		} catch (error) {
			await output.cancel().catch(() => undefined);
			throw error;
		}
		if (!decoderConfig) throw new Error('The video encoder produced no stream settings.');
		return { index: segment.index, decoderConfig, packets };
	}

	dispose(): void {
		this.renderer.dispose();
	}
}

/** Compose and encode every frame here, in one pass of one encoder. */
async function renderFrames(job: VideoSegmentJob, destination: VideoSampleSource): Promise<void> {
	// Canvas text never loads CSS fonts itself; the first frame must not use the fallback.
	await loadTextFonts(job.project);
	const renderer = new TimelineFrameRenderer(job.project, job.settings);
	try {
		for (let frame = 0; frame < job.totalFrames; frame++) {
			throwIfAborted(job.signal);
			await encodeFrame(
				renderer,
				destination,
				job.settings.startFrame,
				frame,
				job.project.metadata.fps
			);
			job.onProgress(frame + 1);
		}
	} finally {
		renderer.dispose();
	}
}

/** Write segments encoded elsewhere as one stream. */
async function writeSegments(
	segments: AsyncIterable<EncodedVideoSegment>,
	destination: EncodedVideoPacketSource
): Promise<void> {
	let sequence = 0;
	for await (const { packets, decoderConfig } of segments) {
		for (const { data, type, timestamp, duration } of packets) {
			await destination.add(
				new EncodedPacket(data, type, timestamp, duration, sequence),
				sequence === 0 ? { decoderConfig } : undefined
			);
			sequence++;
		}
	}
}

interface VideoTrackWriter {
	source: VideoSampleSource | EncodedVideoPacketSource;
	/** Fills the track. The file must have started. */
	write: () => Promise<void>;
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
	return { source, write: () => renderFrames(job, source) };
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
	const codec = (await canEncodeVideo(requestedCodec, {
		width,
		height,
		bitrate
	}))
		? requestedCodec
		: await getFirstEncodableVideoCodec(supportedCodecs, {
				width,
				height,
				bitrate
			});
	if (!codec) throw new Error(`This browser cannot encode video for ${format.toUpperCase()}.`);
	const artifactTarget = await createArtifactTarget(outputFormat.mimeType, format);
	const output = new Output({
		format: outputFormat,
		target: artifactTarget.target
	});
	const requestedSubtitleMode =
		options.subtitleMode ?? (options.burnSubtitles === false ? 'none' : 'burn');
	const subtitleMode = resolveSubtitleMode(requestedSubtitleMode, format);
	const videoTrack = createVideoTrack(
		{
			project,
			settings: {
				format,
				codec,
				bitrate,
				width,
				height,
				startFrame,
				burnSubtitles: subtitleMode === 'burn'
			},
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

	let audioSource: AudioSampleSource | null = null;
	if (hasAudio) {
		const audioCodec = defaultAudioCodecFor(format);
		await ensureAudioEncoder(audioCodec);
		audioSource = new AudioSampleSource({
			codec: audioCodec,
			bitrate: MIX_AUDIO_BITRATE
		});
		output.addAudioTrack(audioSource);
	}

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

	async function runFeed(): Promise<void> {
		if (!hasAudio || !audioSource) return;
		const source = audioSource;
		try {
			// Sound encodes beside the frames, so the frames alone report progress.
			await feedMixedAudio(
				source,
				mixEntries,
				audioDurationSeconds,
				options.signal,
				() => undefined
			);
		} finally {
			source.close();
			audioSource = null;
		}
	}
	const finishAudio = startProfileSpan('Video audio', 'Mix and encode');
	const feedTask = runFeed().finally(finishAudio);
	feedTask.catch(() => undefined);

	try {
		await videoTrack.write();
		videoTrack.source.close();
		report(options, 'encoding', totalFrames, totalFrames);
		await feedTask;
		report(options, 'finalizing', totalFrames, totalFrames);
		const finishFinalize = startProfileSpan('Export', 'Finalize');
		await output.finalize().finally(finishFinalize);
	} catch (error) {
		try {
			if (output.state === 'started') await output.cancel();
		} catch {
			// The original failure below matters more than cancel errors.
		}
		await artifactTarget.discard();
		throw error;
	}

	const blob = await artifactTarget.finish();
	return {
		fileName: `${safeExportName(project.name)}.${format}`,
		blob,
		sidecar: subtitleMode === 'sidecar' ? sidecarFor(project, startFrame, endFrame) : undefined,
		discardScratch: artifactTarget.discard,
		renderPath: 'render',
		fallbackReason,
		reencodedSeconds: totalFrames / fps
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

function timelineMixEntries(project: Project, startFrame: number, endFrame: number): MixEntry[] {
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

/** Mix bounded windows of the timeline audio and feed them to an encoder. */
async function feedMixedAudio(
	source: AudioSampleSource,
	entries: MixEntry[],
	durationSeconds: number,
	signal: AbortSignal | undefined,
	onProgress: (progress: number) => void,
	advance?: (seconds: number) => Promise<void>
): Promise<number> {
	let samplesFed = 0;
	let windows = 0;
	const totalSamples = Math.ceil(durationSeconds * MIX_SAMPLE_RATE);
	for await (const win of mixAudioWindows(entries, durationSeconds, signal)) {
		throwIfAborted(signal);
		windows++;
		const windowSamples = win.samples[0]!.length;
		for (let off = 0; off < windowSamples; off += AUDIO_ENCODE_CHUNK_FRAMES) {
			throwIfAborted(signal);
			const frameCount = Math.min(AUDIO_ENCODE_CHUNK_FRAMES, windowSamples - off);
			const planar = new Float32Array(frameCount * MIX_CHANNELS);
			for (let c = 0; c < MIX_CHANNELS; c++)
				planar.set(win.samples[c]!.subarray(off, off + frameCount), c * frameCount);
			const timestamp = (samplesFed + off) / MIX_SAMPLE_RATE;
			const sample = new AudioSample({
				data: planar,
				format: 'f32-planar',
				numberOfChannels: MIX_CHANNELS,
				sampleRate: MIX_SAMPLE_RATE,
				timestamp
			});
			try {
				await source.add(sample);
			} finally {
				sample.close();
			}
			await advance?.(timestamp);
		}
		samplesFed += windowSamples;
		onProgress(totalSamples > 0 ? samplesFed / totalSamples : 1);
	}
	return windows;
}

/** Copy the plan's packet ranges into one file; only an instant-video plan encodes, and only audio. */
async function executeInstantPlan(
	project: Project,
	plan: InstantPlan,
	options: Pick<RenderExportOptions, 'signal' | 'onProgress'>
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
	const artifactTarget = await createArtifactTarget(format.mimeType, plan.format);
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
							bitrate: MIX_AUDIO_BITRATE,
							feed: async (source, advance) => {
								await feedMixedAudio(
									source,
									mixEntries,
									plan.durationSeconds,
									options.signal,
									() => undefined,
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
		fileName: `${safeExportName(project.name)}.${plan.format}`,
		blob: await artifactTarget.finish(),
		sidecar:
			plan.subtitleMode === 'sidecar'
				? sidecarFor(project, plan.startFrame, plan.endFrame)
				: undefined,
		discardScratch: artifactTarget.discard,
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
	const artifactTarget = await createArtifactTarget(format.mimeType, options.format);
	const output = new Output({ format, target: artifactTarget.target });
	const codec = options.format === 'mp3' ? 'mp3' : options.format === 'aac' ? 'aac' : 'pcm-s16';
	await ensureAudioEncoder(codec);
	const source = new AudioSampleSource({
		codec,
		bitrate: options.format === 'wav' ? undefined : MIX_AUDIO_BITRATE
	});
	output.addAudioTrack(source);
	try {
		await output.start();
		throwIfAborted(options.signal);
		report(options, 'encoding', 0, totalFrames);
		const producedWindows = await feedMixedAudio(
			source,
			entries,
			durationSeconds,
			options.signal,
			(ratio) => report(options, 'encoding', Math.round(totalFrames * ratio), totalFrames)
		);
		if (producedWindows === 0) throw new Error('The audio mix is empty.');
		source.close();
		report(options, 'finalizing', totalFrames, totalFrames);
		const finishFinalize = startProfileSpan('Export', 'Finalize');
		await output.finalize().finally(finishFinalize);
	} catch (error) {
		try {
			if (output.state === 'started') await output.cancel();
		} catch {
			// Keep the first failure.
		}
		await artifactTarget.discard();
		throw error;
	}
	const blob = await artifactTarget.finish();
	return {
		fileName: `${safeExportName(project.name)}.${options.format}`,
		blob,
		discardScratch: artifactTarget.discard,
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
