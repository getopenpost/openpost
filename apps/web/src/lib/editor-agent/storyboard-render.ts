/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- MCP arguments pass to storyboardSamples, which checks every field; sheets answer with JSON records for the MCP contract. */
/** Renders contact sheets of one source, or of the composed timeline, for the connected agent. */
import {
	ALL_FORMATS,
	BlobSource,
	CanvasSink,
	EncodedPacketSink,
	Input,
	type InputVideoTrack
} from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { resolveMediaBlob } from '#lib/video-editor/media/import.svelte.ts';
import { greyLevels } from '#lib/video-editor/media/source-motion/source-motion.ts';
import {
	ensureProResDecoderForCodec,
	isProResCodec
} from '#lib/video-editor/media/prores-decoder.ts';
import { TimelineFrameRenderer } from '#lib/video-editor/media/render-export.ts';
import { loadTextFonts } from '#lib/video-editor/typography/text-fonts.svelte.ts';
import type { Project } from '#lib/video-editor/project/types.ts';
import { EditorAgentOperationError } from './browser-relay';
import { FULL_PICTURE, movementCrop, widenToAspect, type Crop } from './movement-crop';
import { encodeEditorSheet } from './preview';
import {
	KEYFRAME_SPACING_SECONDS,
	StoryboardSheet,
	TALLEST_ROW,
	decodeSamples,
	rowsLayout,
	sheetLayout,
	sheetSeconds,
	sheetTimestamp,
	snapToKeyframes,
	storyboardRanges,
	storyboardSamples,
	type SheetPicture
} from './storyboard';

const DEFAULT_SAMPLES = 12;
const KEYFRAME_BATCH = 16;

/** Smallest gap between samples; labels show tenths when it is under a second. */
function closestSpacing(times: readonly number[]): number {
	return times
		.slice(1)
		.reduce((gap, time, index) => Math.min(gap, time - times[index]!), Number.POSITIVE_INFINITY);
}

function rounded(seconds: number): number {
	return Math.round(seconds * 100) / 100;
}

/** Long edge of the frames that crops are cut from: enough detail at half the picture's height. */
const CROP_SOURCE_EDGE = 768;
/** Long edge of the grey frames that show what moves. */
const MOVEMENT_EDGE = 96;

interface HeldFrame {
	picture: SheetPicture | null;
	/** Source seconds shown, or asked for when the frame could not be decoded. */
	seconds: number;
}

function drawRotatedVideoFrame(
	context: OffscreenCanvasRenderingContext2D,
	frame: VideoFrame,
	width: number,
	height: number,
	rotation: number
): void {
	const turns = ((Math.round(rotation / 90) % 4) + 4) % 4;
	if (turns === 0) {
		context.drawImage(frame, 0, 0, width, height);
		return;
	}
	context.save();
	if (turns === 1) {
		context.translate(width, 0);
		context.rotate(Math.PI / 2);
		context.drawImage(frame, 0, 0, height, width);
	} else if (turns === 2) {
		context.translate(width, height);
		context.rotate(Math.PI);
		context.drawImage(frame, 0, 0, width, height);
	} else {
		context.translate(0, height);
		context.rotate(-Math.PI / 2);
		context.drawImage(frame, 0, 0, height, width);
	}
	context.restore();
}

/**
 * Decode keyframe-aligned times in batches of 16 via WebCodecs VideoDecoder
 * instead of flushing after every keyframe inside CanvasSink.
 */
async function decodeKeyframeTimesBatched(
	track: InputVideoTrack,
	times: readonly number[],
	width: number,
	height: number,
	onDecoded: (index: number, canvas: OffscreenCanvas | null, seconds: number) => void
): Promise<boolean> {
	if (isProResCodec(track.codec ?? undefined) || !('VideoDecoder' in globalThis)) return false;
	const config = await track.getDecoderConfig();
	if (!config) return false;
	const supported = await VideoDecoder.isConfigSupported(config).catch(() => ({
		supported: false
	}));
	if (!supported.supported) return false;

	const packetSink = new EncodedPacketSink(track);
	const keyOptions = { verifyKeyPackets: true };
	const resolvedPackets: Array<{ index: number; timestamp: number } | null> = [];
	for (const [index, time] of times.entries()) {
		const packet = await packetSink.getKeyPacket(time, { metadataOnly: true });
		if (!packet || Math.abs(packet.timestamp - time) > 0.002) {
			return false;
		}
		resolvedPackets.push({ index, timestamp: packet.timestamp });
	}

	const rotation = await track.getRotation();
	const decodedQueue: Array<{ index: number; seconds: number; frame: VideoFrame }> = [];
	const pendingMeta: Array<{ index: number; seconds: number }> = [];
	let failure: DOMException | null = null;
	const decoder = new VideoDecoder({
		output: (frame) => {
			const meta = pendingMeta.shift();
			if (!meta) {
				frame.close();
				return;
			}
			decodedQueue.push({ ...meta, frame });
		},
		error: (error) => {
			failure = error;
		}
	});
	try {
		decoder.configure(config);
		for (let offset = 0; offset < resolvedPackets.length; offset += KEYFRAME_BATCH) {
			const batch = resolvedPackets.slice(offset, offset + KEYFRAME_BATCH);
			for (const entry of batch) {
				if (!entry) continue;
				const packet = await packetSink.getKeyPacket(entry.timestamp, keyOptions);
				if (!packet) {
					onDecoded(entry.index, null, times[entry.index]!);
					continue;
				}
				pendingMeta.push({ index: entry.index, seconds: packet.timestamp });
				decoder.decode(packet.toEncodedVideoChunk());
			}
			await decoder.flush();
			if (failure) throw failure;
			while (decodedQueue.length > 0) {
				const item = decodedQueue.shift()!;
				const canvas = new OffscreenCanvas(width, height);
				const context = canvas.getContext('2d', { alpha: false });
				try {
					if (context) {
						drawRotatedVideoFrame(context, item.frame, width, height, rotation);
						onDecoded(item.index, canvas, item.seconds);
					} else {
						onDecoded(item.index, null, item.seconds);
					}
				} finally {
					item.frame.close();
				}
			}
		}
		return true;
	} catch {
		return false;
	} finally {
		for (const item of decodedQueue.splice(0)) item.frame.close();
		if (decoder.state !== 'closed') decoder.close();
	}
}

/** Frames at ascending times, scaled to maxEdge. */
async function holdFrames(
	track: InputVideoTrack,
	times: readonly number[],
	maxEdge = CROP_SOURCE_EDGE,
	preferBatchedKeyframes = false
): Promise<HeldFrame[]> {
	const scale = Math.min(1, maxEdge / Math.max(1, track.displayWidth, track.displayHeight));
	const width = Math.max(1, Math.round(track.displayWidth * scale));
	const height = Math.max(1, Math.round(track.displayHeight * scale));

	if (preferBatchedKeyframes && times.length >= 2) {
		const held: Array<HeldFrame | undefined> = new Array(times.length);
		const usedFastPath = await decodeKeyframeTimesBatched(
			track,
			times,
			width,
			height,
			(index, canvas, seconds) => {
				held[index] = { picture: canvas, seconds };
			}
		);
		if (usedFastPath) {
			const complete: HeldFrame[] = [];
			for (const entry of held) {
				if (!entry) break;
				complete.push(entry);
			}
			if (complete.length === times.length) {
				return complete;
			}
		}
	}

	const sink = new CanvasSink(track, { width, height, fit: 'fill' });
	const frames: HeldFrame[] = [];
	for await (const { index, frame } of decodeSamples(sink, times))
		frames.push({
			picture: frame?.canvas ?? null,
			seconds: frame?.timestamp ?? times[index]!
		});
	return frames;
}

/** The part of the picture where these frames of one shot differ. */
function movementIn(frames: readonly HeldFrame[]): Crop {
	const pictures = frames.flatMap(({ picture }) => (picture ? [picture] : []));
	const { width = 1, height = 1 } = pictures[0] ?? {};
	const scale = MOVEMENT_EDGE / Math.max(width, height);
	const canvas = new OffscreenCanvas(
		Math.max(4, Math.round(width * scale)),
		Math.max(4, Math.round(height * scale))
	);
	const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
	if (!context)
		throw new EditorAgentOperationError('render_unavailable', 'Storyboard canvas is unavailable');
	context.imageSmoothingQuality = 'high';
	const greys = pictures.map((picture) => {
		context.drawImage(picture, 0, 0, canvas.width, canvas.height);
		const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
		return greyLevels(data, new Uint8Array(canvas.width * canvas.height));
	});
	return movementCrop(greys, canvas.width, canvas.height);
}

export async function renderSourceStoryboard(
	media: MediaMetadata,
	args: Record<string, unknown>
): Promise<Record<string, unknown>> {
	if (!media.mimeType.startsWith('video/'))
		throw new EditorAgentOperationError('unsupported', 'Storyboards require a video source');
	if (args.ranges !== undefined) {
		if (['start_seconds', 'end_seconds', 'times_seconds'].some((name) => name in args))
			throw new EditorAgentOperationError(
				'invalid_operation',
				'Use ranges, or start_seconds and end_seconds, or times_seconds'
			);
		return {
			media_id: media.id,
			...(await renderSourceRows(media, storyboardRanges(args.ranges, media.duration)))
		};
	}
	const input = new Input({
		source: new BlobSource(await resolveMediaBlob(media)),
		formats: ALL_FORMATS
	});
	try {
		const track = await input.getPrimaryVideoTrack();
		if (!track) throw new EditorAgentOperationError('unsupported', 'Source has no video frames');
		await ensureProResDecoderForCodec(track.codec);
		const requested = storyboardSamples({
			explicit: args.times_seconds,
			start: args.start_seconds,
			end: args.end_seconds,
			samples: args.samples,
			duration: media.duration > 0 ? media.duration : await track.computeDuration(),
			defaultSamples: DEFAULT_SAMPLES,
			names: { explicit: 'times_seconds', start: 'start_seconds', end: 'end_seconds' },
			integer: false
		});
		// Explicit times are close checks, so they always show the exact frame.
		const spacing = args.times_seconds === undefined ? closestSpacing(requested) : 0;
		const { times, snapped } =
			spacing > KEYFRAME_SPACING_SECONDS && Number.isFinite(spacing)
				? await snapToKeyframes(track, requested, spacing)
				: { times: requested, snapped: false };
		const pictureAspect = track.displayWidth / track.displayHeight;
		const zoom = args.zoom === true;
		const uncroppedLayout = sheetLayout(times.length, pictureAspect);
		const maxEdge = zoom
			? CROP_SOURCE_EDGE
			: Math.max(uncroppedLayout.cellWidth, uncroppedLayout.cellHeight);
		const frames = await holdFrames(track, times, maxEdge, snapped);
		const movement = zoom ? movementIn(frames) : FULL_PICTURE;
		const crop = widenToAspect(movement, 1 / TALLEST_ROW, pictureAspect);
		const layout = zoom
			? sheetLayout(times.length, (crop.width / crop.height) * pictureAspect)
			: uncroppedLayout;
		const sheet = new StoryboardSheet(layout);
		const tenths = closestSpacing(times) < 1;
		for (const [index, { picture, seconds }] of frames.entries())
			sheet.draw(index, picture, sheetSeconds(seconds, tenths), crop);
		const failed = frames.flatMap(({ picture, seconds }) => (picture ? [] : [rounded(seconds)]));
		if (failed.length === times.length)
			throw new EditorAgentOperationError(
				'render_unavailable',
				'None of the requested source frames could be decoded'
			);
		return {
			media_id: media.id,
			times_seconds: frames.map(({ seconds }) => rounded(seconds)),
			columns: layout.columns,
			...(snapped && { keyframe_snapped: true }),
			...(failed.length > 0 && { failed_times_seconds: failed }),
			...(await encodeEditorSheet(sheet.canvas))
		};
	} finally {
		input.dispose?.();
	}
}

const FRAMES_PER_ROW = 6;

/**
 * One row of frames per range, from its first to its last moment, with its number on the first
 * frame. Each row is cropped to where it moves: across a room, someone is a fifth of the picture
 * and what they hold is a few pixels.
 */
export async function renderSourceRows(
	media: MediaMetadata,
	ranges: ReadonlyArray<{ number: number; start: number; end: number }>
): Promise<Record<string, unknown>> {
	const input = new Input({
		source: new BlobSource(await resolveMediaBlob(media)),
		formats: ALL_FORMATS
	});
	try {
		const track = await input.getPrimaryVideoTrack();
		if (!track) throw new EditorAgentOperationError('unsupported', 'Source has no video frames');
		await ensureProResDecoderForCodec(track.codec);
		const moments: Array<{ time: number; row: number }> = [];
		let allSnapped = true;
		for (const [row, { start, end }] of ranges.entries()) {
			const spacing = (end - start) / FRAMES_PER_ROW;
			// The outer frames sit close to the edges, where a clip most often goes wrong.
			const first = start + Math.min(1, spacing / 2);
			const last = end - Math.min(1, spacing / 2);
			const times = Array.from(
				{ length: FRAMES_PER_ROW },
				(_, column) => first + ((last - first) * column) / (FRAMES_PER_ROW - 1)
			);
			const snappedRow = await snapToKeyframes(track, times, Math.min(2, spacing));
			if (!snappedRow.snapped) allSnapped = false;
			for (const time of snappedRow.times) moments.push({ time, row });
		}
		moments.sort((left, right) => left.time - right.time);
		const rows: HeldFrame[][] = ranges.map(() => []);
		const frames = await holdFrames(
			track,
			moments.map(({ time }) => time),
			CROP_SOURCE_EDGE,
			allSnapped
		);
		for (const [index, frame] of frames.entries()) rows[moments[index]!.row]!.push(frame);

		const pictureAspect = track.displayWidth / track.displayHeight;
		const crops = rows.map((row) => widenToAspect(movementIn(row), 1 / TALLEST_ROW, pictureAspect));
		const sheet = new StoryboardSheet(
			rowsLayout(
				crops.map((crop) => (crop.width / crop.height) * pictureAspect),
				FRAMES_PER_ROW
			)
		);
		for (const [row, frames] of rows.entries())
			for (const [column, { picture, seconds }] of frames.entries()) {
				const label = sheetSeconds(seconds);
				sheet.draw(
					row * FRAMES_PER_ROW + column,
					picture,
					column === 0 ? `#${ranges[row]!.number}  ${label}` : label,
					crops[row]
				);
			}
		return { columns: FRAMES_PER_ROW, ...(await encodeEditorSheet(sheet.canvas)) };
	} finally {
		input.dispose?.();
	}
}

/**
 * Renders frames of the finished edit through the export compositor. One
 * renderer serves the whole sheet, so sources open once and seek between frames.
 */
export async function renderComposedStoryboard(
	project: Project,
	durationInFrames: number,
	args: Record<string, unknown>,
	assertCurrent: () => Promise<void>
): Promise<Record<string, unknown>> {
	const frames = storyboardSamples({
		explicit: args.frames,
		start: args.start_frame,
		end: args.end_frame,
		samples: args.samples,
		duration: durationInFrames,
		defaultSamples: DEFAULT_SAMPLES,
		names: { explicit: 'frames', start: 'start_frame', end: 'end_frame' },
		integer: true
	});
	const { fps, width, height } = project.metadata;
	const layout = sheetLayout(frames.length, width / height);
	const sheet = new StoryboardSheet(layout);
	const tenths = closestSpacing(frames) < fps;
	const createRenderer = () =>
		new TimelineFrameRenderer(project, {
			width: layout.cellWidth,
			height: layout.cellHeight,
			burnSubtitles: true
		});
	await loadTextFonts(project);
	const failed: Array<{ frame: number; reason: string }> = [];
	let renderer = createRenderer();
	try {
		for (const [index, frame] of frames.entries()) {
			await assertCurrent();
			let image: OffscreenCanvas | null = null;
			try {
				image = await renderer.render(frame);
			} catch (error) {
				failed.push({ frame, reason: error instanceof Error ? error.message : String(error) });
				renderer.dispose();
				renderer = createRenderer();
			}
			sheet.draw(index, image, sheetTimestamp(frame / fps, tenths));
		}
	} finally {
		renderer.dispose();
	}
	await assertCurrent();
	if (failed.length === frames.length)
		throw new EditorAgentOperationError('render_unavailable', failed[0]!.reason);
	return {
		frames,
		fps,
		columns: layout.columns,
		...(failed.length > 0 && { failed }),
		...(await encodeEditorSheet(sheet.canvas))
	};
}
