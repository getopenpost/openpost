/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- MCP arguments pass to storyboardSamples, which checks every field; sheets answer with JSON records for the MCP contract. */
/** Renders contact sheets of one source, or of the composed timeline, for the connected agent. */
import { ALL_FORMATS, BlobSource, CanvasSink, Input } from 'mediabunny';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { resolveMediaBlob } from '#lib/video-editor/media/import.svelte.ts';
import { ensureProResDecoderForCodec } from '#lib/video-editor/media/prores-decoder.ts';
import { TimelineFrameRenderer } from '#lib/video-editor/media/render-export.ts';
import { loadTextFonts } from '#lib/video-editor/typography/text-fonts.svelte.ts';
import type { Project } from '#lib/video-editor/project/types.ts';
import { EditorAgentOperationError } from './browser-relay';
import { encodeEditorSheet } from './preview';
import {
	KEYFRAME_SPACING_SECONDS,
	StoryboardSheet,
	decodeSamples,
	sheetLayout,
	sheetTimestamp,
	snapToKeyframes,
	storyboardSamples
} from './storyboard';

const DEFAULT_SAMPLES = 12;

/** Smallest gap between samples; labels show tenths when it is under a second. */
function closestSpacing(times: readonly number[]): number {
	return times
		.slice(1)
		.reduce((gap, time, index) => Math.min(gap, time - times[index]!), Number.POSITIVE_INFINITY);
}

function rounded(seconds: number): number {
	return Math.round(seconds * 100) / 100;
}

export async function renderSourceStoryboard(
	media: MediaMetadata,
	args: Record<string, unknown>
): Promise<Record<string, unknown>> {
	if (!media.mimeType.startsWith('video/'))
		throw new EditorAgentOperationError('unsupported', 'Storyboards require a video source');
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
		const layout = sheetLayout(times.length, track.displayWidth / track.displayHeight);
		const sheet = new StoryboardSheet(layout);
		const sink = new CanvasSink(track, {
			width: layout.cellWidth,
			height: layout.cellHeight,
			fit: 'fill',
			poolSize: 2
		});
		const tenths = closestSpacing(times) < 1;
		const shown: number[] = [];
		const failed: number[] = [];
		for await (const { index, frame } of decodeSamples(sink, times)) {
			const seconds = frame?.timestamp ?? times[index]!;
			sheet.draw(index, frame?.canvas ?? null, sheetTimestamp(seconds, tenths));
			shown.push(rounded(seconds));
			if (!frame) failed.push(rounded(seconds));
		}
		if (failed.length === times.length)
			throw new EditorAgentOperationError(
				'render_unavailable',
				'None of the requested source frames could be decoded'
			);
		return {
			media_id: media.id,
			times_seconds: shown,
			columns: layout.columns,
			...(snapped && { keyframe_snapped: true }),
			...(failed.length > 0 && { failed_times_seconds: failed }),
			...(await encodeEditorSheet(sheet.canvas))
		};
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
	await loadTextFonts(project.timeline?.items ?? []);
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
