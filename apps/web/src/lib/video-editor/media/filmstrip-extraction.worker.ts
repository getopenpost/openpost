/**
 * Ported from FreeCut (MIT) - timeline/workers/filmstrip-extraction-worker.ts.
 *
 * Extracts filmstrip frames at 1 source frame per second. Keyframe-aligned or
 * widely spaced targets decode directly through a batched WebCodecs
 * VideoDecoder (no inter-frame work and fewer flushes). Exact inter-frame
 * targets are grouped by GOP so each GOP decodes at most once.
 */

import {
	ALL_FORMATS,
	BlobSource,
	CanvasSink,
	EncodedPacketSink,
	Input,
	type EncodedPacket,
	type InputVideoTrack
} from 'mediabunny';
import { ensureProResDecoderForCodec, isProResCodec } from './prores-decoder';
import { FILMSTRIP_EXTRACT_HEIGHT, FILMSTRIP_FRAME_RATE } from './filmstrip-plan';

const IMAGE_FORMAT = 'image/jpeg';
const IMAGE_QUALITY = 0.7;
const KEYFRAME_BATCH = 16;
const NEAR_KEYFRAME_TOLERANCE_SECONDS = 0.45;
const SPARSE_KEYFRAME_SPACING_SECONDS = 3;

export interface FilmstripExtractRequest {
	type: 'extract';
	requestId: string;
	blob: Blob;
	durationSeconds: number;
	targetIndices: number[];
}

interface FilmstripAbortRequest {
	type: 'abort';
	requestId: string;
}

interface FilmstripWarmRequest {
	type: 'warm';
	requestId: string;
}

export interface FilmstripProgressResponse {
	type: 'progress';
	requestId: string;
	savedFrames: Array<{ index: number; blob: Blob }>;
	bitmapFrames: Array<{ index: number; bitmap: ImageBitmap }>;
	progress: number;
}

export interface FilmstripCompleteResponse {
	type: 'complete';
	requestId: string;
	frameCount: number;
	unavailableIndices: number[];
}

export interface FilmstripErrorResponse {
	type: 'error';
	requestId: string;
	error: string;
}

export interface FilmstripWarmedResponse {
	type: 'warmed';
	requestId: string;
}

export type FilmstripWorkerResponse =
	| FilmstripProgressResponse
	| FilmstripCompleteResponse
	| FilmstripErrorResponse
	| FilmstripWarmedResponse;

type WorkerRequest = FilmstripExtractRequest | FilmstripAbortRequest | FilmstripWarmRequest;

interface TargetFrame {
	index: number;
	timestamp: number;
	priority: number;
}

interface KeyframeJob {
	packet: EncodedPacket;
	indices: number[];
}

const activeRequests = new Map<string, { aborted: boolean }>();

function drawRotatedFrame(
	context: OffscreenCanvasRenderingContext2D,
	source: CanvasImageSource,
	width: number,
	height: number,
	rotation: number
): void {
	const turns = (((Math.round(rotation / 90) % 4) + 4) % 4) as 0 | 1 | 2 | 3;
	if (turns === 0) {
		context.drawImage(source, 0, 0, width, height);
		return;
	}
	context.save();
	if (turns === 1) {
		context.translate(width, 0);
		context.rotate(Math.PI / 2);
		context.drawImage(source, 0, 0, height, width);
	} else if (turns === 2) {
		context.translate(width, height);
		context.rotate(Math.PI);
		context.drawImage(source, 0, 0, width, height);
	} else {
		context.translate(0, height);
		context.rotate(-Math.PI / 2);
		context.drawImage(source, 0, 0, height, width);
	}
	context.restore();
}

function medianPositiveSpacing(targets: readonly TargetFrame[]): number {
	if (targets.length < 2) return Number.POSITIVE_INFINITY;
	const sorted = targets.map((frame) => frame.timestamp).sort((a, b) => a - b);
	const gaps: number[] = [];
	for (let i = 1; i < sorted.length; i++) {
		const gap = sorted[i]! - sorted[i - 1]!;
		if (gap > 0) gaps.push(gap);
	}
	if (gaps.length === 0) return Number.POSITIVE_INFINITY;
	gaps.sort((a, b) => a - b);
	return gaps[Math.floor(gaps.length / 2)]!;
}

async function planExtraction(
	track: InputVideoTrack,
	targets: readonly TargetFrame[],
	nativeDecoder: boolean
): Promise<{ keyframeJobs: KeyframeJob[]; exactOrdered: TargetFrame[] }> {
	if (!nativeDecoder || targets.length === 0) {
		return {
			keyframeJobs: [],
			exactOrdered: [...targets].sort((a, b) => a.timestamp - b.timestamp)
		};
	}

	const packetSink = new EncodedPacketSink(track);
	const metaOptions = { metadataOnly: true };
	const spacing = medianPositiveSpacing(targets);
	const sparse = spacing >= SPARSE_KEYFRAME_SPACING_SECONDS;
	const snapTolerance = sparse ? spacing / 2 : NEAR_KEYFRAME_TOLERANCE_SECONDS;

	const keyframeBySeq = new Map<number, KeyframeJob>();
	const exactGroups = new Map<number, { priority: number; frames: TargetFrame[] }>();
	const ungroupedExact: TargetFrame[] = [];

	for (const frame of targets) {
		const before = await packetSink.getKeyPacket(frame.timestamp, metaOptions);
		const after = before ? await packetSink.getNextKeyPacket(before, metaOptions) : null;
		const candidates = [before, after].filter((packet): packet is EncodedPacket => packet !== null);
		let nearest: EncodedPacket | null = null;
		let nearestDistance = Number.POSITIVE_INFINITY;
		for (const candidate of candidates) {
			const distance = Math.abs(candidate.timestamp - frame.timestamp);
			if (distance < nearestDistance) {
				nearestDistance = distance;
				nearest = candidate;
			}
		}

		if (nearest && nearestDistance <= snapTolerance) {
			const existing = keyframeBySeq.get(nearest.sequenceNumber);
			if (existing) existing.indices.push(frame.index);
			else keyframeBySeq.set(nearest.sequenceNumber, { packet: nearest, indices: [frame.index] });
			continue;
		}

		if (before) {
			const group = exactGroups.get(before.sequenceNumber);
			if (group) {
				group.priority = Math.min(group.priority, frame.priority);
				group.frames.push(frame);
			} else {
				exactGroups.set(before.sequenceNumber, { priority: frame.priority, frames: [frame] });
			}
		} else {
			ungroupedExact.push(frame);
		}
	}

	// Order GOPs by earliest visible priority, and keep timestamps ascending inside each GOP
	// so mediabunny never seeks backward and decodes the same GOP twice.
	const exactOrdered: TargetFrame[] = [];
	const sortedGroups = [...exactGroups.values()].sort((a, b) => a.priority - b.priority);
	for (const group of sortedGroups) {
		group.frames.sort((a, b) => a.timestamp - b.timestamp);
		exactOrdered.push(...group.frames);
	}
	ungroupedExact.sort((a, b) => a.timestamp - b.timestamp);
	exactOrdered.push(...ungroupedExact);

	return { keyframeJobs: [...keyframeBySeq.values()], exactOrdered };
}

async function extractAndSave(
	request: FilmstripExtractRequest,
	state: { aborted: boolean }
): Promise<void> {
	const { requestId, blob, durationSeconds, targetIndices } = request;

	const totalFrames = Math.max(1, Math.ceil(durationSeconds * FILMSTRIP_FRAME_RATE));
	// The client puts visible viewport frames first; preserve priority order.
	const requested = [...new Set(targetIndices)];
	const framesToExtract: TargetFrame[] = requested
		.filter((index) => index >= 0 && index < totalFrames)
		.map((index, priority) => ({ index, timestamp: index / FILMSTRIP_FRAME_RATE, priority }));

	if (framesToExtract.length === 0) {
		self.postMessage({
			type: 'complete',
			requestId,
			frameCount: 0,
			unavailableIndices: []
		} satisfies FilmstripCompleteResponse);
		return;
	}

	const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });

	try {
		const videoTrack = await input.getPrimaryVideoTrack();
		if (!videoTrack) throw new Error('No video track found');
		await ensureProResDecoderForCodec(videoTrack.codec);

		const [squarePixelWidth, squarePixelHeight, rotation] = await Promise.all([
			videoTrack.getSquarePixelWidth(),
			videoTrack.getSquarePixelHeight(),
			videoTrack.getRotation()
		]);
		const quarterTurns = Math.round(rotation / 90) % 2;
		const displayWidth = quarterTurns === 0 ? squarePixelWidth : squarePixelHeight;
		const displayHeight = quarterTurns === 0 ? squarePixelHeight : squarePixelWidth;
		const scale = Math.min(1, FILMSTRIP_EXTRACT_HEIGHT / Math.max(1, displayHeight));
		const outWidth = Math.max(2, Math.round(displayWidth * scale));
		const outHeight = Math.max(2, Math.round(displayHeight * scale));

		const encodeCanvas = new OffscreenCanvas(outWidth, outHeight);
		const encodeContext = encodeCanvas.getContext('2d', { alpha: false });
		if (!encodeContext) throw new Error('Filmstrip canvas context unavailable');

		let savedSinceLastReport: Array<{ index: number; blob: Blob }> = [];
		let bitmapFramesSinceLastReport: Array<{ index: number; bitmap: ImageBitmap }> = [];
		let pendingEncode: Promise<Array<{ index: number; blob: Blob }>> | null = null;
		let extractedCount = 0;
		let completedCount = 0;
		const unavailableIndices: number[] = [];
		const emittedIndices = new Set<number>();

		const flushPendingEncode = async (): Promise<void> => {
			if (!pendingEncode) return;
			savedSinceLastReport.push(...(await pendingEncode));
			pendingEncode = null;
		};

		const reportProgress = (progress: number): void => {
			const savedFrames = savedSinceLastReport;
			const bitmapFrames = bitmapFramesSinceLastReport;
			savedSinceLastReport = [];
			bitmapFramesSinceLastReport = [];
			self.postMessage(
				{
					type: 'progress',
					requestId,
					savedFrames,
					bitmapFrames,
					progress
				} satisfies FilmstripProgressResponse,
				{ transfer: bitmapFrames.map((frame) => frame.bitmap) }
			);
		};

		const emitDrawnCanvas = async (indices: readonly number[]): Promise<void> => {
			await flushPendingEncode();
			for (const index of indices) {
				emittedIndices.add(index);
				bitmapFramesSinceLastReport.push({
					index,
					bitmap: await createImageBitmap(encodeCanvas)
				});
			}
			const indicesCopy = [...indices];
			pendingEncode = encodeCanvas
				.convertToBlob({ type: IMAGE_FORMAT, quality: IMAGE_QUALITY })
				.then((encoded) => indicesCopy.map((index) => ({ index, blob: encoded })));

			extractedCount += indices.length;
			completedCount += indices.length;

			const shouldReport =
				extractedCount <= 3 || extractedCount % 10 === 0 || bitmapFramesSinceLastReport.length > 0;
			if (shouldReport) {
				const progress = Math.min(99, Math.round((completedCount / framesToExtract.length) * 100));
				reportProgress(progress);
			}
		};

		const config = !isProResCodec(videoTrack.codec ?? undefined)
			? await videoTrack.getDecoderConfig()
			: null;
		const nativeDecoder =
			Boolean(config) &&
			typeof VideoDecoder !== 'undefined' &&
			(await VideoDecoder.isConfigSupported(config!).catch(() => ({ supported: false })))
				.supported === true;

		const { keyframeJobs, exactOrdered } = await planExtraction(
			videoTrack,
			framesToExtract,
			nativeDecoder
		);

		// Fast path: decode keyframe-snapped targets in batches directly via WebCodecs.
		if (keyframeJobs.length > 0 && config && !state.aborted) {
			const packetSink = new EncodedPacketSink(videoTrack);
			const keyOptions = { verifyKeyPackets: true };
			const decodedQueue: Array<{ indices: number[]; frame: VideoFrame }> = [];
			const pendingJobIndices: number[][] = [];
			let failure: DOMException | null = null;
			const decoder = new VideoDecoder({
				output: (frame) => {
					const indices = pendingJobIndices.shift();
					if (!indices || state.aborted) {
						frame.close();
						return;
					}
					decodedQueue.push({ indices, frame });
				},
				error: (error) => {
					failure = error;
				}
			});
			try {
				decoder.configure(config);
				for (
					let offset = 0;
					offset < keyframeJobs.length && !state.aborted;
					offset += KEYFRAME_BATCH
				) {
					const batch = keyframeJobs.slice(offset, offset + KEYFRAME_BATCH);
					for (const job of batch) {
						if (state.aborted) break;
						const fullPacket = await packetSink.getKeyPacket(job.packet.timestamp, keyOptions);
						if (!fullPacket) {
							unavailableIndices.push(...job.indices);
							completedCount += job.indices.length;
							continue;
						}
						pendingJobIndices.push(job.indices);
						decoder.decode(fullPacket.toEncodedVideoChunk());
					}
					if (state.aborted) break;
					await decoder.flush();
					if (failure) throw failure;
					while (decodedQueue.length > 0 && !state.aborted) {
						const item = decodedQueue.shift()!;
						try {
							drawRotatedFrame(encodeContext, item.frame, outWidth, outHeight, rotation);
						} finally {
							item.frame.close();
						}
						await emitDrawnCanvas(item.indices);
					}
				}
			} catch {
				// Fall back to exact CanvasSink decoding for any jobs that did not complete.
				const exactSet = new Set(exactOrdered.map((frame) => frame.index));
				for (const job of keyframeJobs) {
					for (const index of job.indices) {
						if (emittedIndices.has(index) || exactSet.has(index)) continue;
						const original = framesToExtract.find((frame) => frame.index === index);
						if (original) {
							exactOrdered.push(original);
							exactSet.add(index);
						}
					}
				}
				exactOrdered.sort((a, b) => a.timestamp - b.timestamp);
			} finally {
				for (const item of decodedQueue.splice(0)) item.frame.close();
				if (decoder.state !== 'closed') decoder.close();
			}
		}

		// Exact path: GOP-grouped ascending order so no GOP is decoded twice.
		if (exactOrdered.length > 0 && !state.aborted) {
			const sink = new CanvasSink(videoTrack, {
				width: outWidth,
				height: outHeight,
				fit: 'fill',
				poolSize: 4
			});

			async function* timestampGenerator(): AsyncGenerator<number> {
				for (const frame of exactOrdered) {
					if (state.aborted) return;
					yield frame.timestamp;
				}
			}

			let frameListIndex = 0;
			for await (const wrapped of sink.canvasesAtTimestamps(timestampGenerator())) {
				if (state.aborted) break;

				const frame = exactOrdered[frameListIndex];
				if (!frame) break;

				if (!wrapped) {
					unavailableIndices.push(frame.index);
					completedCount++;
					frameListIndex++;
					continue;
				}

				encodeContext.drawImage(wrapped.canvas, 0, 0, outWidth, outHeight);
				await emitDrawnCanvas([frame.index]);
				frameListIndex++;
			}
		}

		await flushPendingEncode();
		if (
			(savedSinceLastReport.length > 0 || bitmapFramesSinceLastReport.length > 0) &&
			!state.aborted
		) {
			reportProgress(99);
		}

		if (!state.aborted) {
			self.postMessage({
				type: 'complete',
				requestId,
				frameCount: extractedCount,
				unavailableIndices
			} satisfies FilmstripCompleteResponse);
		}
	} finally {
		input.dispose();
	}
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
	const { type } = event.data;

	try {
		switch (type) {
			case 'extract': {
				const request = event.data;
				const state = { aborted: false };
				activeRequests.set(request.requestId, state);
				try {
					await extractAndSave(request, state);
				} finally {
					activeRequests.delete(request.requestId);
				}
				break;
			}
			case 'abort': {
				const state = activeRequests.get(event.data.requestId);
				if (state) state.aborted = true;
				break;
			}
			case 'warm': {
				self.postMessage({
					type: 'warmed',
					requestId: event.data.requestId
				} satisfies FilmstripWarmedResponse);
				break;
			}
		}
	} catch (error) {
		self.postMessage({
			type: 'error',
			requestId: event.data.requestId,
			error: error instanceof Error ? error.message : String(error)
		} satisfies FilmstripErrorResponse);
	}
};

export {};
