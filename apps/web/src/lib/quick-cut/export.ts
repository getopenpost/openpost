import { startProfileSpan } from '$lib/performance/profiling';
import {
	ALL_FORMATS,
	BlobSource,
	Conversion,
	EncodedAudioPacketSource,
	EncodedPacketSink,
	EncodedVideoPacketSource,
	Input,
	Mp4OutputFormat,
	Output,
	WebMOutputFormat,
	canEncodeAudio,
	type OutputFormat,
	type VideoCodec,
	type AudioCodec
} from 'mediabunny';
import type { QuickCutSegment, QuickCutSource, CutMode } from './types';
import {
	estimateOutputBytes,
	resolveSegmentCutMode,
	getSelectedVideoStream,
	getSelectedAudioStreams,
	validateStreamSelection
} from './model';
import { createStreamingOutputTarget } from '$lib/video/stream-target';
import { probeSourceFile, resolveSourceFile } from './source';
import { ensureAc3DecoderForCodec } from '@openpost/editor-shared/media';
import { requireWorkspaceRoot } from '@openpost/editor-shared/workspace';
import { openBlobWriter, exists, removeEntry } from '@openpost/editor-shared/workspace';
import {
	projectExportFilePath,
	exportFilePath,
	PROJECTS_DIR,
	EXPORTS_DIR,
	sanitizeWorkspaceFileName
} from '@openpost/editor-shared/workspace';
import {
	copyContainerMetadata,
	readTrackMetadata
} from '$lib/video-editor/export/container-metadata';
import {
	containerForSource,
	containerSupportsAudioCodec,
	createOutputFormat,
	isVideoContainer,
	type ExportContainer
} from '$lib/video-editor/export/container-formats';
import {
	planSourceParts,
	type InstantBlocker,
	type InstantPart,
	type InstantSourceInfo
} from '$lib/video-editor/export/instant-plan';
import { probeInstantSourceFile } from '$lib/video-editor/export/instant-sources';
import { copyPackets, PacketCopyError } from '$lib/video-editor/export/packet-copy';

export interface QuickCutExportProgress {
	phase: 'preparing' | 'copying' | 'transcoding' | 'finalizing';
	segmentIndex: number;
	totalSegments: number;
	bytesWritten: number;
	elapsedMs: number;
	etaMs: number | null;
	fraction: number;
}

export interface QuickCutExportOptions {
	sources: QuickCutSource[];
	segments: QuickCutSegment[];
	cutMode: CutMode;
	merge: boolean;
	signal?: AbortSignal;
	onProgress?: (p: QuickCutExportProgress) => void;
}

type LocalExportProgress = (fraction: number, bytesWritten: number) => void;

const TRANSCODE_STORAGE_MULTIPLIER = 2;

export interface QuickCutScratchArtifact {
	scratchPath: string;
	fileName: string;
	scratchFile: File;
	wasLossless: boolean;
	reason: string;
	estimatedBytes: number;
}

export async function discardScratchFile(scratchPath: string): Promise<void> {
	try {
		const root = await navigator.storage.getDirectory();
		const dir = await root.getDirectoryHandle('openpost-video-streams', { create: false });
		await dir.removeEntry(scratchPath).catch(() => undefined);
	} catch {
		// ignore
	}
}

function throwIfAborted(signal?: AbortSignal): void {
	if (signal?.aborted) throw new DOMException('Export cancelled.', 'AbortError');
}

function containerFor(source: QuickCutSource): ExportContainer {
	return containerForSource(source.mimeType, source.name);
}

function outputFormatForSource(source: QuickCutSource): OutputFormat {
	return createOutputFormat(containerFor(source));
}

function mimeForFormat(format: OutputFormat): string {
	return format.mimeType;
}

function extensionForFormat(format: OutputFormat): string {
	return format.fileExtension.replace(/^\./, '');
}

function safeBaseName(name: string): string {
	return name.replace(/\.[^.]+$/, '') || 'output';
}

function segmentFileName(base: string, segment: QuickCutSegment, ext: string): string {
	return `${base} [${segment.start.toFixed(2)}-${segment.end.toFixed(2)}].${ext}`;
}

function mergedFileName(
	sources: QuickCutSource[],
	segments: readonly QuickCutSegment[],
	ext: string
): string {
	const firstSourceId = segments[0]?.sourceId;
	const firstSource = firstSourceId
		? sources.find((source) => source.id === firstSourceId)
		: undefined;
	const base = firstSource ? safeBaseName(firstSource.name) : 'output';
	return `${base} [merged ${Date.now()}].${ext}`;
}

/** The packet ranges one output copies, or why it must re-encode. */
interface QuickCutOutputPlan {
	segmentIds: string[];
	parts: InstantPart[];
	blockers: InstantBlocker[];
	video: boolean;
	audio: boolean;
}

export interface PreflightResult {
	eligible: boolean;
	reason: string;
	requiresTranscode: boolean;
	outputFormat: OutputFormat;
	estimatedBytes: number;
	snapInfo: Array<{
		segmentId: string;
		snappedStart: number;
		delta: number;
		direction: 'before' | 'after' | 'exact';
	}>;
	perSegment: Array<{
		segmentId: string;
		requiresTranscode: boolean;
		reason: string;
		snappedStart: number | null;
	}>;
	/** One plan for a merged export, or one per segment. Export runs exactly these. */
	outputs: QuickCutOutputPlan[];
}

function ineligible(reason: string, outputFormat: OutputFormat = createOutputFormat('mp4')) {
	return {
		eligible: false,
		reason,
		requiresTranscode: false,
		outputFormat,
		estimatedBytes: 0,
		snapInfo: [],
		perSegment: [],
		outputs: []
	} satisfies PreflightResult;
}

function blockerReason(blocker: InstantBlocker): string {
	switch (blocker.code) {
		case 'keyframe':
			return 'Start is not on a keyframe';
		case 'out-point':
			return 'End splits a group of reordered frames';
		case 'source-mismatch':
			return 'Sources use different encoder settings';
		case 'source-unread':
			return 'The source could not be inspected';
		case 'container':
			return 'Source codecs require re-encoding for this container';
		case 'audio-mismatch':
			return 'Audio settings differ between sources';
		case 'audio-container':
			return 'Source audio requires re-encoding for this container';
		case 'muted-clip':
			return 'Some segments have no audio track';
		case 'edited-audio':
			return 'Exact audio cuts require sample-accurate re-encoding';
		default:
			return 'This range requires re-encoding';
	}
}

const probes = new Map<string, Promise<InstantSourceInfo>>();

/** Probe the selected streams of a source once per file and stream choice. */
function probeQuickCutSource(source: QuickCutSource, signal?: AbortSignal) {
	const video = getSelectedVideoStream(source)?.index ?? null;
	const audio = getSelectedAudioStreams(source)[0]?.index ?? null;
	const key = [source.id, source.size, source.lastModified ?? '', video, audio].join('|');
	const cached = probes.get(key);
	if (cached) return cached;
	const pending = resolveSourceFile(source, signal).then((file) =>
		probeInstantSourceFile(source.id, new BlobSource(file), {
			videoTrack: video,
			audioTrack: audio,
			signal
		})
	);
	probes.set(key, pending);
	pending.catch(() => probes.delete(key));
	return pending;
}

async function probeQuickCutSources(
	sources: readonly QuickCutSource[],
	signal?: AbortSignal
): Promise<Map<string, InstantSourceInfo>> {
	const entries = await Promise.all(
		sources.map(async (source) => {
			try {
				return [source.id, await probeQuickCutSource(source, signal)] as const;
			} catch (error) {
				if (signal?.aborted) throw error;
				return null;
			}
		})
	);
	return new Map(entries.filter((entry) => entry !== null));
}

function isAudioOnly(source: QuickCutSource): boolean {
	return getSelectedVideoStream(source) === null;
}

/** Plan one output from its segments with the editor's instant export rules. */
function planOutput(
	segments: readonly QuickCutSegment[],
	sourceById: ReadonlyMap<string, QuickCutSource>,
	probed: ReadonlyMap<string, InstantSourceInfo>,
	cutMode: CutMode,
	container: ExportContainer
): QuickCutOutputPlan {
	const video = segments.some((segment) => !isAudioOnly(sourceById.get(segment.sourceId)!));
	const audio = segments.some(
		(segment) => getSelectedAudioStreams(sourceById.get(segment.sourceId)!).length > 0
	);
	const plan = planSourceParts(
		segments.map((segment) => ({
			itemIds: [segment.id],
			mediaId: segment.sourceId,
			sourceStart: segment.start,
			sourceEnd: segment.end,
			cuts: resolveSegmentCutMode(segment, cutMode) === 'exact' ? 'exact' : 'fast'
		})),
		probed,
		{
			format: container,
			fps: sourceById.get(segments[0]!.sourceId)?.fps ?? 30,
			video,
			audio: audio ? 'copy' : 'none'
		}
	);
	const blockers = [...plan.blockers, ...plan.audioBlockers];
	// Copied audio packets are about 20 ms long; exact audio-only cuts re-encode to the sample.
	if (!video && segments.some((segment) => resolveSegmentCutMode(segment, cutMode) === 'exact')) {
		blockers.push({ code: 'edited-audio', itemIds: segments.map((segment) => segment.id) });
	}
	return {
		segmentIds: segments.map((segment) => segment.id),
		parts: plan.parts,
		blockers,
		video,
		audio
	};
}

export async function preflightExport(
	sources: QuickCutSource[],
	segments: QuickCutSegment[],
	cutMode: CutMode,
	merge: boolean,
	signal?: AbortSignal
): Promise<PreflightResult> {
	if (segments.length === 0) return ineligible('No segments selected.');
	const enabled = segments.filter((s) => s.enabled !== false);
	if (enabled.length === 0) return ineligible('No enabled segments.');
	const sourceById = new Map(sources.map((s) => [s.id, s]));
	for (const seg of enabled) {
		const src = sourceById.get(seg.sourceId);
		if (!src) return ineligible(`Segment ${seg.id.slice(0, 6)} has missing source.`);
		if (seg.end > src.duration + 0.001) {
			return ineligible(`Segment end beyond source duration for ${src.name}.`);
		}
		if (seg.end <= seg.start) return ineligible('Segment end must be after start.');
	}
	const firstSource = sourceById.get(enabled[0]!.sourceId)!;
	const container = containerFor(firstSource);
	const outputFormat = createOutputFormat(container);
	const estimatedBytes = estimateOutputBytes(enabled, sources);
	const used = [...new Set(enabled.map((segment) => segment.sourceId))].map((id) =>
		sourceById.get(id)!
	);
	for (const src of used) {
		const err = validateStreamSelection(src);
		if (err) return { ...ineligible(`${src.name}: ${err}`, outputFormat), estimatedBytes };
	}
	if (merge && used.some(isAudioOnly) && used.some((source) => !isAudioOnly(source))) {
		return {
			...ineligible(
				'Video and audio-only segments cannot share one merged visual output.',
				outputFormat
			),
			estimatedBytes
		};
	}
	if (
		!isVideoContainer(container) &&
		used.some((source) => getSelectedAudioStreams(source).length > 1)
	) {
		return {
			...ineligible(
				'This format can only carry one audio track. Choose one audio track or use MP4, MOV, MKV, or WebM.',
				outputFormat
			),
			estimatedBytes
		};
	}

	const probed = await probeQuickCutSources(used, signal);
	const outputs = merge
		? [planOutput(enabled, sourceById, probed, cutMode, container)]
		: enabled.map((segment) =>
				planOutput(
					[segment],
					sourceById,
					probed,
					cutMode,
					containerFor(sourceById.get(segment.sourceId)!)
				)
			);
	const segmentOutput = (segmentId: string) =>
		outputs.find((output) => output.segmentIds.includes(segmentId))!;
	const perSegment: PreflightResult['perSegment'] = enabled.map((segment) => {
		const output = segmentOutput(segment.id);
		const own = output.blockers.find((blocker) => blocker.itemIds.includes(segment.id));
		const blocker = own ?? output.blockers[0];
		const part = output.parts.find((candidate) => candidate.itemIds.includes(segment.id));
		return {
			segmentId: segment.id,
			requiresTranscode: blocker !== undefined,
			reason: blocker ? blockerReason(blocker) : 'Lossless packet copy',
			snappedStart: blocker ? null : (part?.sourceStart ?? segment.start)
		};
	});
	const snapInfo: PreflightResult['snapInfo'] = outputs.flatMap((output) =>
		output.blockers.length > 0
			? []
			: output.parts.map((part) => ({
					segmentId: part.itemIds[0]!,
					snappedStart: part.sourceStart,
					delta: -(part.leadIn ?? 0),
					direction: part.leadIn ? ('before' as const) : ('exact' as const)
				}))
	);
	const requiresTranscode = outputs.some((output) => output.blockers.length > 0);
	const leadIn = snapInfo.reduce((total, snap) => total - snap.delta, 0);
	let reason = 'Lossless copy.';
	if (requiresTranscode) {
		const first = outputs.flatMap((output) => output.blockers)[0]!;
		reason = merge
			? `${blockerReason(first)}, so the merged file is re-encoded.`
			: 'Some segments require re-encoding; others are copied losslessly.';
	} else if (leadIn > 0.001) {
		reason = `Lossless copy from the nearest keyframes adds ${leadIn.toFixed(2)} s before the kept ranges.`;
	}

	let storageState: 'ok' | 'unknown' | 'insufficient' = 'unknown';
	try {
		const storage = globalThis.navigator?.storage;
		if (storage?.estimate) {
			const est = await storage.estimate();
			const quota = est.quota ?? 0;
			const usage = est.usage ?? 0;
			if (quota > 0) {
				const headroom = estimatedBytes * (requiresTranscode ? TRANSCODE_STORAGE_MULTIPLIER : 1);
				storageState = usage + headroom > quota ? 'insufficient' : 'ok';
			}
		}
	} catch {
		storageState = 'unknown';
	}
	if (storageState === 'insufficient') {
		return {
			...ineligible('Not enough storage for this export.', outputFormat),
			estimatedBytes,
			snapInfo,
			perSegment
		};
	}
	return {
		eligible: true,
		reason,
		requiresTranscode: merge && requiresTranscode,
		outputFormat,
		estimatedBytes,
		snapInfo,
		perSegment,
		outputs
	};
}

/** Copy one planned output's packet ranges into a streamed scratch file. */
async function exportPlannedCopy(
	sources: QuickCutSource[],
	output: QuickCutOutputPlan,
	format: ExportContainer,
	fileName: string,
	signal?: AbortSignal,
	onProgress?: LocalExportProgress
): Promise<QuickCutScratchArtifact> {
	throwIfAborted(signal);
	const sourceById = new Map(sources.map((source) => [source.id, source]));
	const streaming = await createStreamingOutputTarget(signal);
	try {
		const first = sourceById.get(output.parts[0]!.mediaId)!;
		await copyPackets({
			format,
			target: streaming.target,
			sources: new Map(
				[...new Set(output.parts.map((part) => part.mediaId))].map((id) => {
					const source = sourceById.get(id)!;
					return [
						id,
						{
							open: async () => new BlobSource(await resolveSourceFile(source, signal)),
							videoTrack: getSelectedVideoStream(source)?.index ?? null,
							audioTracks: getSelectedAudioStreams(source).map((stream) => stream.index)
						}
					];
				})
			),
			parts: output.parts.map((part) => ({
				sourceId: part.mediaId,
				sourceStart: part.sourceStart,
				sourceEnd: part.sourceEnd,
				outputStart: part.outputStart
			})),
			video: output.video,
			audio: output.audio ? { mode: 'copy' } : { mode: 'none' },
			frameRate: getSelectedVideoStream(first)?.fps ?? first.fps ?? undefined,
			signal,
			onProgress: (fraction) => onProgress?.(fraction, streaming.bytesWritten)
		});
		const scratchFile = await streaming.file(fileName, mimeForFormat(createOutputFormat(format)));
		const leadIn = output.parts.reduce((total, part) => total + (part.leadIn ?? 0), 0);
		return {
			scratchPath: streaming.storageKey ?? scratchFile.name,
			fileName: scratchFile.name,
			scratchFile,
			wasLossless: true,
			reason:
				leadIn > 0.001
					? `Copied losslessly from the nearest keyframes (+${leadIn.toFixed(2)} s).`
					: 'Copied losslessly.',
			estimatedBytes: scratchFile.size
		};
	} catch (error) {
		await streaming.discard().catch(() => undefined);
		throw error;
	}
}

/** Re-encoded audio keeps the source codec when this browser can encode it into the container. */
async function transcodeAudioCodec(
	format: OutputFormat,
	sourceCodec: string | null | undefined
): Promise<AudioCodec | undefined> {
	const container = format instanceof WebMOutputFormat ? 'webm' : null;
	const supported = format.getSupportedAudioCodecs();
	// SAFETY: probe codec strings are mediabunny AudioCodec values.
	const codec = sourceCodec as AudioCodec | null | undefined;
	if (codec && supported.includes(codec) && (await canEncodeAudio(codec).catch(() => false))) {
		return codec;
	}
	if (container === 'webm') return 'opus';
	if (supported.includes('aac')) return 'aac';
	return undefined;
}

async function exportSingleTranscode(
	source: QuickCutSource,
	segment: QuickCutSegment,
	signal?: AbortSignal,
	onProgress?: LocalExportProgress
): Promise<QuickCutScratchArtifact> {
	throwIfAborted(signal);
	const selectedVideo = getSelectedVideoStream(source);
	const selectedAudios = getSelectedAudioStreams(source);
	if (!selectedVideo && selectedAudios.length === 0) {
		throw new Error(`No tracks selected for ${source.name}.`);
	}
	const file = await resolveSourceFile(source, signal);
	const format = outputFormatForSource(source);
	const ext = extensionForFormat(format);
	const base = safeBaseName(source.name);
	const streaming = await createStreamingOutputTarget(signal);
	let input: Input | null = null;
	try {
		input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
		for (const aud of selectedAudios) await ensureAc3DecoderForCodec(aud.codec);
		if (selectedVideo) await ensureAc3DecoderForCodec(selectedVideo.codec);
		const selectedVideoIndexTrans = selectedVideo?.index ?? -1;
		const selectedAudioIndicesTrans = new Set(selectedAudios.map((a) => a.index));
		const audioCodec = await transcodeAudioCodec(format, selectedAudios[0]?.codec);
		const conversion = await Conversion.init({
			input,
			output: new Output({ format, target: streaming.target }),
			trim: { start: segment.start, end: segment.end },
			video: (track, n) => {
				const idx = n - 1;
				if (selectedVideo && idx === selectedVideoIndexTrans) return { forceTranscode: true };
				return { discard: true };
			},
			audio: (track, n) => {
				const idx = n - 1;
				if (selectedAudioIndicesTrans.has(idx)) return { forceTranscode: true, codec: audioCodec };
				return { discard: true };
			}
		});
		if (!conversion.isValid) {
			await streaming.discard();
			throw new Error('Transcode conversion not valid.');
		}
		conversion.onProgress = (fraction) =>
			onProgress?.(Math.min(1, Math.max(0, fraction)), streaming.bytesWritten);
		onProgress?.(0, streaming.bytesWritten);
		if (signal) {
			const abort = () => void conversion.cancel().catch(() => undefined);
			signal.addEventListener('abort', abort, { once: true });
			try {
				await conversion.execute();
			} finally {
				signal.removeEventListener('abort', abort);
			}
		} else {
			await conversion.execute();
		}
		onProgress?.(1, streaming.bytesWritten);
		const scratchFile = await streaming.file(
			segmentFileName(base, segment, ext),
			mimeForFormat(format)
		);
		return {
			scratchPath: streaming.storageKey ?? scratchFile.name,
			fileName: scratchFile.name,
			scratchFile,
			wasLossless: false,
			reason: 'Exact cut required re-encoding.',
			estimatedBytes: scratchFile.size
		};
	} catch (e) {
		await streaming.discard().catch(() => undefined);
		if (e instanceof DOMException && e.name === 'AbortError') throw e;
		throw e;
	} finally {
		try {
			input?.dispose?.();
		} catch {
			// ignore
		}
	}
}

async function exportMergedAudioTranscode(
	sources: QuickCutSource[],
	segments: QuickCutSegment[],
	preflight: PreflightResult,
	signal?: AbortSignal,
	onProgress?: (progress: QuickCutExportProgress) => void
): Promise<QuickCutScratchArtifact> {
	const sourceById = new Map(sources.map((source) => [source.id, source]));
	const temporary: Array<{
		source: QuickCutSource;
		segment: QuickCutSegment;
		discard(): Promise<void>;
	}> = [];
	const startedAt = Date.now();
	try {
		for (let index = 0; index < segments.length; index++) {
			throwIfAborted(signal);
			const segment = segments[index]!;
			const source = sourceById.get(segment.sourceId);
			if (!source) throw new Error(`Source missing for segment ${segment.id}.`);
			const sourceFile = await resolveSourceFile(source, signal);
			const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(sourceFile) });
			const stream = await createStreamingOutputTarget(signal);
			try {
				const selectedAudios = getSelectedAudioStreams(source);
				for (const aud of selectedAudios) await ensureAc3DecoderForCodec(aud.codec);
				const selectedAudioIndices = new Set(selectedAudios.map((a) => a.index));
				const audioCodec = await transcodeAudioCodec(
					preflight.outputFormat,
					selectedAudios[0]?.codec
				);
				const conversion = await Conversion.init({
					input,
					output: new Output({ format: preflight.outputFormat, target: stream.target }),
					trim: { start: segment.start, end: segment.end },
					video: () => ({ discard: true }),
					audio: (track, n) => {
						const idx = n - 1;
						if (selectedAudioIndices.has(idx)) return { forceTranscode: true, codec: audioCodec };
						return { discard: true };
					}
				});
				if (!conversion.isValid)
					throw new Error(`Audio conversion is not valid for ${source.name}.`);
				conversion.onProgress = (fraction) => {
					const elapsed = Date.now() - startedAt;
					const overallFraction = (index + Math.min(1, Math.max(0, fraction))) / segments.length;
					onProgress?.({
						phase: 'transcoding',
						segmentIndex: index + 1,
						totalSegments: segments.length,
						bytesWritten:
							temporary.reduce((total, item) => total + item.source.size, 0) + stream.bytesWritten,
						elapsedMs: elapsed,
						etaMs:
							overallFraction > 0
								? Math.round((elapsed / overallFraction) * (1 - overallFraction))
								: null,
						fraction: overallFraction
					});
				};
				const onAbort = (): void => void conversion.cancel().catch(() => undefined);
				signal?.addEventListener('abort', onAbort, { once: true });
				try {
					await conversion.execute();
				} finally {
					signal?.removeEventListener('abort', onAbort);
				}
				const extension = extensionForFormat(preflight.outputFormat);
				const file = await stream.file(
					`quick-cut-audio-${index}.${extension}`,
					mimeForFormat(preflight.outputFormat)
				);
				const converted = await probeSourceFile(file, undefined, undefined, signal);
				const duration = Math.min(segment.end - segment.start, converted.duration);
				if (duration <= 0)
					throw new Error(`Audio conversion produced no duration for ${source.name}.`);
				temporary.push({
					source: converted,
					segment: { ...segment, sourceId: converted.id, start: 0, end: duration },
					discard: stream.discard
				});
			} catch (error) {
				await stream.discard().catch(() => undefined);
				throw error;
			} finally {
				input.dispose?.();
			}
			const elapsed = Date.now() - startedAt;
			onProgress?.({
				phase: 'transcoding',
				segmentIndex: index + 1,
				totalSegments: segments.length,
				bytesWritten: temporary.reduce((total, item) => total + item.source.size, 0),
				elapsedMs: elapsed,
				etaMs: Math.round((elapsed / (index + 1)) * (segments.length - index - 1)),
				fraction: (index + 1) / segments.length
			});
		}
		let outputStart = 0;
		const parts = temporary.map((item) => {
			const part = {
				itemIds: [item.segment.id],
				mediaId: item.source.id,
				sourceStart: 0,
				sourceEnd: item.segment.end,
				outputStart
			};
			outputStart += item.segment.end;
			return part;
		});
		const artifact = await exportPlannedCopy(
			temporary.map((item) => item.source),
			{
				segmentIds: segments.map((segment) => segment.id),
				parts,
				blockers: [],
				video: false,
				audio: true
			},
			containerFor(sourceById.get(segments[0]!.sourceId)!),
			mergedFileName(sources, segments, extensionForFormat(preflight.outputFormat)),
			signal
		);
		artifact.wasLossless = false;
		artifact.reason = 'Merged with sample-accurate audio re-encoding.';
		return artifact;
	} finally {
		for (const item of temporary) await item.discard().catch(() => undefined);
	}
}

async function exportMergedTranscode(
	sources: QuickCutSource[],
	segments: QuickCutSegment[],
	preflight: PreflightResult,
	signal?: AbortSignal,
	onProgress?: (p: QuickCutExportProgress) => void
): Promise<QuickCutScratchArtifact> {
	throwIfAborted(signal);
	const enabledSourceIds = new Set(segments.map((segment) => segment.sourceId));
	const hasVideo = sources.some(
		(source) => enabledSourceIds.has(source.id) && getSelectedVideoStream(source) !== null
	);
	if (!hasVideo) {
		return exportMergedAudioTranscode(sources, segments, preflight, signal, onProgress);
	}
	const sourceById = new Map(sources.map((s) => [s.id, s]));
	const format = preflight.outputFormat;
	const ext = extensionForFormat(format);
	const finalStreaming = await createStreamingOutputTarget(signal);
	const finalOutput = new Output({ format, target: finalStreaming.target });
	const webmOutput = format instanceof WebMOutputFormat;
	const videoCodec: VideoCodec = webmOutput ? 'vp9' : 'avc';
	const audioCodec: AudioCodec = webmOutput ? 'opus' : 'aac';
	const firstOutputSource = sourceById.get(segments[0]!.sourceId)!;
	const firstFps = getSelectedVideoStream(firstOutputSource)?.fps ?? null;
	const outputAudioTrackCount = Math.max(
		0,
		...segments.map((segment) => getSelectedAudioStreams(sourceById.get(segment.sourceId)!).length)
	);
	const metadataFile = await resolveSourceFile(firstOutputSource, signal);
	const metadataInput = new Input({ formats: ALL_FORMATS, source: new BlobSource(metadataFile) });
	let videoTrackMetadata = {};
	let audioTrackMetadata: Awaited<ReturnType<typeof readTrackMetadata>>[] = [];
	try {
		await copyContainerMetadata(metadataInput, finalOutput);
		const selectedVideo = getSelectedVideoStream(firstOutputSource);
		if (selectedVideo) {
			const videoTracks = await metadataInput.getVideoTracks().catch(() => []);
			const track = videoTracks[selectedVideo.index];
			if (track) videoTrackMetadata = await readTrackMetadata(track);
		}
		const selectedAudio = getSelectedAudioStreams(firstOutputSource);
		const audioTracks = await metadataInput.getAudioTracks().catch(() => []);
		audioTrackMetadata = await Promise.all(
			selectedAudio.map(async (stream) => {
				const track = audioTracks[stream.index];
				return track ? readTrackMetadata(track) : {};
			})
		);
	} finally {
		metadataInput.dispose?.();
	}
	const videoSource = new EncodedVideoPacketSource(videoCodec);
	finalOutput.addVideoTrack(videoSource, {
		...videoTrackMetadata,
		frameRate: firstFps !== null && firstFps > 0 ? firstFps : undefined
	});
	const audioSources: EncodedAudioPacketSource[] = [];
	if (outputAudioTrackCount > 0) {
		for (let ai = 0; ai < outputAudioTrackCount; ai++) {
			const src = new EncodedAudioPacketSource(audioCodec);
			audioSources.push(src);
			finalOutput.addAudioTrack(src, audioTrackMetadata[ai]);
		}
	}
	const startTime = Date.now();
	let muxedTime = 0;
	let videoSeq = 0;
	const audioSeqs: number[] = Array.from({ length: outputAudioTrackCount }, () => 0);
	const onAbort = () => {
		// Closing the target can reject with the same abort handled by the export.
		if (finalOutput.state === 'started') void finalOutput.cancel().catch(() => undefined);
	};
	signal?.addEventListener('abort', onAbort, { once: true });
	const tempScratches: Array<{
		file: File;
		path: string;
		discard: () => Promise<void>;
	}> = [];
	try {
		await finalOutput.start();
		for (let idx = 0; idx < segments.length; idx++) {
			throwIfAborted(signal);
			const seg = segments[idx]!;
			const src = sourceById.get(seg.sourceId)!;
			const file = await resolveSourceFile(src, signal);
			const selVideo = getSelectedVideoStream(src);
			const selAudios = getSelectedAudioStreams(src);
			for (const a of selAudios) await ensureAc3DecoderForCodec(a.codec);
			if (selVideo) await ensureAc3DecoderForCodec(selVideo.codec);
			const tempStreaming = await createStreamingOutputTarget(signal);
			const tempInput = new Input({
				formats: ALL_FORMATS,
				source: new BlobSource(file)
			});
			const selVideoIdx = selVideo?.index ?? -1;
			const selAudioIdxSet = new Set(selAudios.map((a) => a.index));
			const tempConversion = await Conversion.init({
				input: tempInput,
				output: new Output({
					format: webmOutput ? new WebMOutputFormat() : new Mp4OutputFormat(),
					target: tempStreaming.target
				}),
				trim: { start: seg.start, end: seg.end },
				video: (track, n) => {
					const idx = n - 1;
					if (selVideo && idx === selVideoIdx) return { forceTranscode: true, codec: videoCodec };
					return { discard: true };
				},
				audio: (track, n) => {
					const idx = n - 1;
					if (selAudioIdxSet.has(idx)) return { forceTranscode: true, codec: audioCodec };
					return { discard: true };
				}
			});
			if (!tempConversion.isValid) {
				await tempStreaming.discard();
				try {
					tempInput.dispose?.();
				} catch {
					// ignore
				}
				throw new Error(`Transcode not valid for segment ${seg.id.slice(0, 6)}`);
			}
			tempConversion.onProgress = (fraction) => {
				const elapsed = Date.now() - startTime;
				const overallFraction = (idx + Math.min(1, Math.max(0, fraction))) / segments.length;
				onProgress?.({
					phase: 'transcoding',
					segmentIndex: idx + 1,
					totalSegments: segments.length,
					bytesWritten:
						tempScratches.reduce((total, item) => total + item.file.size, 0) +
						tempStreaming.bytesWritten,
					elapsedMs: elapsed,
					etaMs:
						overallFraction > 0
							? Math.round((elapsed / overallFraction) * (1 - overallFraction))
							: null,
					fraction: overallFraction
				});
			};
			const abortConversion = (): void => void tempConversion.cancel().catch(() => undefined);
			signal?.addEventListener('abort', abortConversion, { once: true });
			try {
				await tempConversion.execute();
			} finally {
				signal?.removeEventListener('abort', abortConversion);
			}
			try {
				tempInput.dispose?.();
			} catch {
				// ignore
			}
			const tempFile = await tempStreaming.file(
				`temp-${idx}.${webmOutput ? 'webm' : 'mp4'}`,
				webmOutput ? 'video/webm' : 'video/mp4'
			);
			tempScratches.push({
				file: tempFile,
				path: tempFile.name,
				discard: () => tempStreaming.discard()
			});
			const segInput = new Input({
				formats: ALL_FORMATS,
				source: new BlobSource(tempFile)
			});
			const vTrack = await segInput.getPrimaryVideoTrack();
			if (!vTrack) {
				segInput.dispose?.();
				throw new Error(`No video track in transcoded segment ${src.name}`);
			}
			// Verify the temp file's codec is the forced one
			// SAFETY: validated shape before cast
			const tempCodec = (await vTrack.getCodec()) as VideoCodec | null;
			if (tempCodec !== videoCodec) {
				segInput.dispose?.();
				throw new Error(`Temp codec mismatch: expected ${videoCodec}, got ${tempCodec}`);
			}
			const vSink = new EncodedPacketSink(vTrack);
			const vDec = await vTrack.getDecoderConfig();
			let first = true;
			const segmentDuration = seg.end - seg.start;
			for await (const pkt of vSink.packets()) {
				throwIfAborted(signal);
				if (pkt.timestamp < 0 || pkt.timestamp >= segmentDuration) continue;
				await videoSource.add(
					pkt.clone({
						timestamp: muxedTime + pkt.timestamp,
						duration: Math.min(pkt.duration, segmentDuration - pkt.timestamp),
						sequenceNumber: videoSeq++
					}),
					{
						decoderConfig: first ? (vDec ?? undefined) : undefined
					}
				);
				first = false;
			}
			if (outputAudioTrackCount > 0) {
				const tempAudioTracks = await segInput.getAudioTracks().catch(() => []);
				if (tempAudioTracks.length > audioSources.length) {
					segInput.dispose?.();
					throw new Error(
						`Temp audio track count overflow for ${src.name}: expected at most ${audioSources.length}, got ${tempAudioTracks.length}`
					);
				}
				// Tracks absent from this segment intentionally have no packets in
				// its timestamp window, which decoders present as silence.
				for (let ai = 0; ai < tempAudioTracks.length; ai++) {
					const aTrack = tempAudioTracks[ai]!;
					const aSink = new EncodedPacketSink(aTrack);
					const aDec = await aTrack.getDecoderConfig();
					let aFirst = true;
					for await (const pkt of aSink.packets()) {
						throwIfAborted(signal);
						// Encoder padding must not overlap the next segment's audio.
						if (pkt.timestamp < 0 || pkt.timestamp >= segmentDuration) continue;
						await audioSources[ai]!.add(
							pkt.clone({
								timestamp: muxedTime + pkt.timestamp,
								duration: Math.min(pkt.duration, segmentDuration - pkt.timestamp),
								sequenceNumber: audioSeqs[ai]++
							}),
							{
								decoderConfig: aFirst ? (aDec ?? undefined) : undefined
							}
						);
						aFirst = false;
					}
				}
			} else if ((await segInput.getAudioTracks().catch(() => [])).length > 0) {
				// Unexpected audio when none expected
			}
			segInput.dispose?.();
			muxedTime += seg.end - seg.start;
			if (onProgress) {
				const elapsed = Date.now() - startTime;
				const fraction = (idx + 1) / segments.length;
				onProgress({
					phase: 'transcoding',
					segmentIndex: idx + 1,
					totalSegments: segments.length,
					bytesWritten: 0,
					elapsedMs: elapsed,
					etaMs: Math.round((elapsed / (idx + 1)) * (segments.length - (idx + 1))),
					fraction
				});
			}
		}
		videoSource.close();
		for (const src of audioSources) src.close();
		await finalOutput.finalize();
		const scratchFile = await finalStreaming.file(
			mergedFileName(sources, segments, ext),
			mimeForFormat(format)
		);
		for (const t of tempScratches) await t.discard().catch(() => undefined);
		return {
			scratchPath: finalStreaming.storageKey ?? scratchFile.name,
			fileName: scratchFile.name,
			scratchFile,
			wasLossless: false,
			reason: 'Merged with re-encoding (incompatible streams or exact cuts).',
			estimatedBytes: scratchFile.size
		};
	} catch (e) {
		try {
			if (finalOutput.state === 'started') await finalOutput.cancel();
		} catch {
			// ignore
		}
		await finalStreaming.discard().catch(() => undefined);
		for (const t of tempScratches) await t.discard().catch(() => undefined);
		if (e instanceof DOMException && e.name === 'AbortError') throw e;
		throw e;
	} finally {
		signal?.removeEventListener('abort', onAbort);
	}
}

export async function exportSegments(
	options: QuickCutExportOptions
): Promise<QuickCutScratchArtifact[]> {
	const { sources, segments, cutMode, merge, signal, onProgress } = options;
	const enabled = segments.filter((s) => s.enabled !== false);
	if (enabled.length === 0) throw new Error('No segments to export.');
	const finishPreflight = startProfileSpan('Quick Cut', 'Preflight');
	const preflight = await preflightExport(sources, enabled, cutMode, merge, signal).finally(
		finishPreflight
	);
	if (!preflight.eligible) throw new Error(preflight.reason);
	const finishProfile = startProfileSpan('Quick Cut', 'Export');
	const startTime = Date.now();
	const artifacts: QuickCutScratchArtifact[] = [];
	let lastReportedFraction = 0;
	let lastReportedBytes = 0;
	const reportProgress = (
		phase: QuickCutExportProgress['phase'],
		segmentIndex: number,
		totalSegments: number,
		fraction: number,
		bytesWritten: number
	): void => {
		const boundedFraction = Math.min(1, Math.max(lastReportedFraction, fraction));
		lastReportedFraction = boundedFraction;
		lastReportedBytes = Math.max(lastReportedBytes, bytesWritten);
		const elapsedMs = Date.now() - startTime;
		onProgress?.({
			phase,
			segmentIndex,
			totalSegments,
			bytesWritten: lastReportedBytes,
			elapsedMs,
			etaMs:
				boundedFraction > 0
					? Math.max(0, Math.round((elapsedMs / boundedFraction) * (1 - boundedFraction)))
					: null,
			fraction: boundedFraction
		});
	};
	const sourceById = new Map(sources.map((source) => [source.id, source]));
	try {
		if (merge) {
			const output = preflight.outputs[0]!;
			const detailedMergedProgress = (progress: QuickCutExportProgress): void =>
				reportProgress(
					progress.phase,
					progress.segmentIndex,
					progress.totalSegments,
					progress.fraction,
					progress.bytesWritten
				);
			let art: QuickCutScratchArtifact | null = null;
			let fallback: string | null = null;
			if (output.blockers.length === 0) {
				try {
					art = await exportPlannedCopy(
						sources,
						output,
						containerFor(sourceById.get(enabled[0]!.sourceId)!),
						mergedFileName(sources, enabled, extensionForFormat(preflight.outputFormat)),
						signal,
						(fraction, bytesWritten) =>
							reportProgress(
								'copying',
								Math.min(enabled.length, Math.max(1, Math.ceil(fraction * enabled.length))),
								enabled.length,
								fraction,
								bytesWritten
							)
					);
				} catch (error) {
					if (!(error instanceof PacketCopyError)) throw error;
					fallback = error.message;
				}
			}
			if (!art) {
				art = await exportMergedTranscode(
					sources,
					enabled,
					preflight,
					signal,
					detailedMergedProgress
				);
				if (fallback) art.reason = `Re-encoded after lossless copy was unavailable: ${fallback}`;
			}
			artifacts.push(art);
			reportProgress(
				art.wasLossless ? 'copying' : 'transcoding',
				enabled.length,
				enabled.length,
				1,
				art.estimatedBytes
			);
			return artifacts;
		}
		for (let i = 0; i < enabled.length; i++) {
			throwIfAborted(signal);
			const seg = enabled[i]!;
			const output = preflight.outputs[i]!;
			const src = sourceById.get(seg.sourceId)!;
			const completedBytes = artifacts.reduce((sum, artifact) => sum + artifact.estimatedBytes, 0);
			const localProgress =
				(phase: QuickCutExportProgress['phase']): LocalExportProgress =>
				(fraction, bytesWritten) =>
					reportProgress(
						phase,
						i + 1,
						enabled.length,
						(i + fraction) / enabled.length,
						completedBytes + bytesWritten
					);
			let art: QuickCutScratchArtifact | null = null;
			let fallback: string | null = null;
			if (output.blockers.length === 0) {
				const format = outputFormatForSource(src);
				try {
					art = await exportPlannedCopy(
						sources,
						output,
						containerFor(src),
						segmentFileName(safeBaseName(src.name), seg, extensionForFormat(format)),
						signal,
						localProgress('copying')
					);
				} catch (error) {
					if (!(error instanceof PacketCopyError)) throw error;
					fallback = error.message;
				}
			}
			if (!art) {
				art = await exportSingleTranscode(src, seg, signal, localProgress('transcoding'));
				if (fallback) art.reason = `Re-encoded after lossless copy was unavailable: ${fallback}`;
			}
			artifacts.push(art);
			reportProgress(
				art.wasLossless ? 'copying' : 'transcoding',
				i + 1,
				enabled.length,
				(i + 1) / enabled.length,
				artifacts.reduce((sum, artifact) => sum + artifact.estimatedBytes, 0)
			);
		}
		return artifacts;
	} catch (e) {
		for (const a of artifacts) await discardScratchFile(a.scratchPath).catch(() => undefined);
		throw e;
	} finally {
		finishProfile?.();
	}
}

export async function copyScratchToWorkspace(
	scratchFile: File,
	workspaceProjectId: string | undefined,
	fileName: string,
	signal?: AbortSignal
): Promise<{ fileName: string; relPath: string }> {
	const root = requireWorkspaceRoot();
	// Correct unique name handling
	let uniqueName = sanitizeWorkspaceFileName(fileName);
	for (let n = 2; n < 1000; n++) {
		const existsNow = await exists(
			root,
			workspaceProjectId
				? projectExportFilePath(workspaceProjectId, uniqueName)
				: exportFilePath(uniqueName)
		);
		if (!existsNow) break;
		const dot = fileName.lastIndexOf('.');
		const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
		const ext = dot > 0 ? fileName.slice(dot) : '';
		uniqueName = sanitizeWorkspaceFileName(`${stem} (${n})${ext}`);
	}
	const finalName = uniqueName;
	const writer = await openBlobWriter(
		root,
		workspaceProjectId
			? projectExportFilePath(workspaceProjectId, finalName)
			: exportFilePath(finalName)
	);
	let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
	try {
		const stream = scratchFile.stream();
		reader = stream.getReader();
		while (true) {
			throwIfAborted(signal);
			const { done, value } = await reader.read();
			if (done) break;
			if (value) await writer.write(value);
		}
		await writer.close();
	} catch (e) {
		try {
			await reader?.cancel();
		} catch {
			// ignore
		}
		// SAFETY: validated shape before cast
		await writer.abort(e as Error).catch(() => undefined);
		await removeEntry(
			root,
			workspaceProjectId
				? projectExportFilePath(workspaceProjectId, finalName)
				: exportFilePath(finalName)
		).catch(() => undefined);
		throw e;
	} finally {
		try {
			reader?.releaseLock();
		} catch {
			// ignore
		}
	}
	const relBase = workspaceProjectId
		? `${PROJECTS_DIR}/${workspaceProjectId}/${EXPORTS_DIR}`
		: EXPORTS_DIR;
	return { fileName: finalName, relPath: `${relBase}/${finalName}` };
}
