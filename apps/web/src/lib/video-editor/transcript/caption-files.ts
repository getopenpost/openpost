/**
 * SRT and WebVTT files in and out of the timeline. People, the media import flow and agents
 * import through `importCaptionFile`; export and sidecar rendering go through
 * `exportCaptionFile`.
 */
import type { SubtitleCue, TimelineItem } from '../project/types';
import { m } from '$lib/paraglide/messages';
import { UserFacingError } from '$lib/errors';
import { execute } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { ensureOpenTrackForRange } from '../timeline/actions/track-placement';
import { captionTimelineOffset } from './caption-source-mapping';
import { sourceSecondsToTimelineFrame } from '../timeline/utils/media-item-frames';
import {
	captionFileFormat,
	formatSrt,
	formatVtt,
	parseSrt,
	type CaptionFileFormat,
	type SrtCue
} from './srt';

export { CAPTION_FILE_EXTENSIONS, captionFileFormat, type CaptionFileFormat } from './srt';

export interface ImportCaptionFileOptions {
	fileName?: string;
	/**
	 * Timeline frame where the file's 00:00:00 lands. Defaults to the sequence start. It can be
	 * negative when the file belongs to a clip trimmed at its start; cues before frame 0 drop.
	 */
	atFrame?: number;
}

function cuesAtFrame(cues: readonly SrtCue[], fps: number, atFrame: number): SubtitleCue[] {
	return cues.flatMap((cue) => {
		const end = atFrame + Math.round(cue.endSeconds * fps);
		if (end <= 0) return [];
		const startFrame = Math.max(0, atFrame + Math.round(cue.startSeconds * fps));
		return [
			{
				id: crypto.randomUUID(),
				startFrame,
				endFrame: Math.max(startFrame + 1, end),
				text: cue.text
			}
		];
	});
}

/**
 * Where a caption file made for a clip's media should start: the timeline frame of the media's
 * first frame, through the clip's trim and speed.
 */
export function captionFileFrameForClip(clip: TimelineItem, timelineFps: number): number {
	return clip.type === 'video' || clip.type === 'audio'
		? sourceSecondsToTimelineFrame({ ...clip, isReversed: false }, 0, timelineFps)
		: clip.from;
}

/**
 * Add a caption layer from an SRT or WebVTT file as one undoable edit. Cue times are kept as
 * sequence frames from `atFrame`, on the first free video track.
 */
export function importCaptionFile(content: string, options: ImportCaptionFileOptions = {}): string {
	const parsed = parseSrt(content);
	if (parsed.length === 0) throw new UserFacingError(m.video_editor_subtitle_import_empty());
	const fps = timelineStore.fps;
	const cues = cuesAtFrame(parsed, fps, Math.round(options.atFrame ?? 0));
	if (cues.length === 0) throw new UserFacingError(m.video_editor_subtitle_import_empty());
	const from = cues[0]!.startFrame;
	const end = cues.reduce((max, cue) => Math.max(max, cue.endFrame), from + 1);
	const format =
		captionFileFormat(options.fileName ?? '') ??
		(content.trimStart().startsWith('WEBVTT') ? 'vtt' : 'srt');
	// SAFETY: execute returns the action's own string id unchanged.
	return execute('ADD_SUBTITLE_ITEM', () => {
		const label =
			options.fileName?.replace(/\.(srt|vtt)$/i, '') || m.video_editor_export_subtitles();
		const targetTrack = ensureOpenTrackForRange({
			kind: 'video',
			itemType: 'subtitle',
			from,
			durationInFrames: end - from,
			label
		});
		const id = crypto.randomUUID();
		timelineStore._setItems([
			...timelineStore.items,
			{
				id,
				trackId: targetTrack.id,
				from,
				durationInFrames: end - from,
				label,
				type: 'subtitle',
				captionSource: {
					type: 'subtitle-import',
					clipId: id,
					mediaId: 'captions',
					...(options.fileName && { fileName: options.fileName }),
					format
				},
				cues
			} satisfies TimelineItem
		]);
		return id;
	}) as string;
}

function collectSubtitleCues(
	items: readonly TimelineItem[],
	fps: number,
	startFrame = 0,
	endFrame = Number.POSITIVE_INFINITY
): SrtCue[] {
	return items
		.filter((item) => item.type === 'subtitle')
		.flatMap((item) =>
			(item.cues ?? []).map((cue) => ({
				...cue,
				startFrame: Math.max(item.from, cue.startFrame + captionTimelineOffset(item)),
				endFrame: Math.min(
					item.from + item.durationInFrames,
					cue.endFrame + captionTimelineOffset(item)
				)
			}))
		)
		.filter(
			(cue) =>
				cue.endFrame > cue.startFrame && cue.endFrame > startFrame && cue.startFrame < endFrame
		)
		.map((cue) => ({
			startSeconds: Math.max(0, Math.max(cue.startFrame, startFrame) - startFrame) / fps,
			endSeconds: Math.max(1, Math.min(cue.endFrame, endFrame) - startFrame) / fps,
			text: cue.text
		}))
		.sort((left, right) => left.startSeconds - right.startSeconds);
}

/** Every caption layer on the timeline as one SRT or WebVTT file, timed from `startFrame`. */
export function exportCaptionFile(
	items: readonly TimelineItem[],
	fps: number,
	format: CaptionFileFormat,
	startFrame?: number,
	endFrame?: number
): string {
	const cues = collectSubtitleCues(items, fps, startFrame, endFrame);
	return format === 'vtt' ? formatVtt(cues) : formatSrt(cues);
}
