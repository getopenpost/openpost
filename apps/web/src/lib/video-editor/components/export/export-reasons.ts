/* Plain-language sentences and fix labels for instant-export blockers. */
import type { VideoCodec } from 'mediabunny';
import { m } from '#lib/paraglide/messages.js';
import type { TimelineItem } from '../../project/types';
import type { InstantBlocker } from '../../export/instant-plan';
import type { SpliceRefusal } from '../../export/splice-reasons';
import { fixReachesInstant, type ExportReason } from '../../export/export-fixes';

export interface ReasonContext {
	fps: number;
	item: (id: string) => TimelineItem | undefined;
	/** Output size the export is set to. */
	width: number;
	height: number;
	format: string;
}

export type ExportFixKind =
	| 'snap-cuts'
	| 'close-gap'
	| 'use-standard-quality'
	| 'use-high-quality'
	| 'use-source-size'
	| 'use-source-codec'
	| 'use-container'
	| 'use-sidecar-captions'
	| 'show-on-timeline';

export function codecLabel(codec: VideoCodec | string | undefined): string {
	switch (codec) {
		case 'avc':
			return 'H.264';
		case 'hevc':
			return 'HEVC';
		case 'vp8':
			return 'VP8';
		case 'vp9':
			return 'VP9';
		case 'av1':
			return 'AV1';
		default:
			return (codec ?? '').toUpperCase();
	}
}

function seconds(value: number): string {
	const rounded = Math.abs(value) < 10 ? value.toFixed(1) : value.toFixed(0);
	return rounded.replace(/\.0$/u, '');
}

/**
 * An estimate in whole seconds, never below 1 s: storage, decoding and the
 * network make sub-second promises unreliable.
 */
export function formatEstimateRounded(value: number): string {
	if (!Number.isFinite(value) || value < 90) {
		return m.video_editor_export_seconds({
			value: String(Math.max(1, Math.ceil(Number.isFinite(value) ? value : 1)))
		});
	}
	return formatEstimate(value);
}

/** "0.4 s", "12 s", "3 min". */
export function formatEstimate(value: number): string {
	if (!Number.isFinite(value) || value <= 0) return m.video_editor_export_seconds({ value: '0.1' });
	if (value < 90) return m.video_editor_export_seconds({ value: seconds(value) });
	return m.video_editor_export_minutes({
		value: String(Math.round(value / 60))
	});
}

/** `HH:MM:SS:FF`, the editor's timecode. */
export function formatTimecode(frame: number, fps: number): string {
	const total = Math.max(0, frame) / Math.max(1, fps);
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const secs = Math.floor(total % 60);
	const frames = Math.floor(Math.max(0, frame) % Math.max(1, Math.round(fps)));
	return [hours, minutes, secs, frames].map((part) => String(part).padStart(2, '0')).join(':');
}

function itemName(id: string | undefined, context: ReasonContext): string {
	const item = id ? context.item(id) : undefined;
	if (!item) return m.video_editor_export_reason_a_clip();
	const label = item.label?.trim() || item.text?.trim();
	return label
		? `“${label.length > 32 ? `${label.slice(0, 31)}…` : label}”`
		: m.video_editor_export_reason_a_clip();
}

function time(frame: number | undefined, context: ReasonContext): string {
	return formatTimecode(frame ?? 0, context.fps).replace(/:\d{2}$/u, '');
}

function blockerText(blocker: InstantBlocker, context: ReasonContext): string {
	const name = itemName(blocker.itemIds[0], context);
	switch (blocker.code) {
		case 'overlay':
			return m.video_editor_export_reason_overlay({ name });
		case 'transition':
			return m.video_editor_export_reason_transition({ name });
		case 'edited-video':
			return m.video_editor_export_reason_edited_video({ name });
		case 'multiple-tracks':
			return m.video_editor_export_reason_multiple_tracks({ name });
		case 'gap':
			return m.video_editor_export_reason_gap({
				time: time(blocker.frame, context)
			});
		case 'frame-rate':
			return m.video_editor_export_reason_frame_rate();
		case 'canvas-size':
			return m.video_editor_export_reason_canvas_size();
		case 'output-size':
			return m.video_editor_export_reason_output_size({
				size: `${context.width}×${context.height}`
			});
		case 'video-codec':
			return m.video_editor_export_reason_video_codec({
				codec: codecLabel(blocker.fix?.kind === 'use-source-codec' ? blocker.fix.codec : '')
			});
		case 'container':
			return m.video_editor_export_reason_container({
				format: context.format.toUpperCase()
			});
		case 'source-mismatch':
			return m.video_editor_export_reason_source_mismatch({ name });
		case 'hdr-source':
			return m.video_editor_export_reason_hdr_source({ name });
		case 'keyframe':
			return m.video_editor_export_reason_cuts_one({ name });
		case 'out-point':
			return m.video_editor_export_reason_out_point({ name });
		case 'captions-burn':
			return m.video_editor_export_reason_captions_burn();
		case 'captions-embed':
			return m.video_editor_export_reason_captions_embed({
				format: context.format.toUpperCase()
			});
		case 'missing-media':
		case 'source-unread':
			return m.video_editor_export_reason_missing_media({ name });
		case 'no-video':
			return m.video_editor_export_reason_no_video();
		case 'other-audio':
			return m.video_editor_export_reason_other_audio({ name });
		case 'edited-audio':
			return m.video_editor_export_reason_edited_audio({ name });
		case 'muted-clip':
			return m.video_editor_export_reason_muted_clip({ name });
		case 'master-audio':
			return m.video_editor_export_reason_master_audio();
		case 'audio-mismatch':
		case 'audio-container':
		case 'audio-codec':
			return m.video_editor_export_reason_audio_format();
		default:
			return m.video_editor_export_reason_other();
	}
}

function spliceRefusalText(refusal: SpliceRefusal, context: ReasonContext): string {
	const name = itemName(refusal.itemIds[0], context);
	switch (refusal.code) {
		case 'draft-quality':
			return m.video_editor_export_reason_draft_quality();
		case 'output-codec':
			return m.video_editor_export_reason_video_codec({ codec: 'H.264' });
		case 'output-container':
			return m.video_editor_export_reason_container({
				format: context.format.toUpperCase()
			});
		case 'output-size':
			return m.video_editor_export_reason_output_size({
				size: `${context.width}×${context.height}`
			});
		case 'odd-dimensions':
			return m.video_editor_export_reason_odd_dimensions();
		case 'source-codec':
			return m.video_editor_export_reason_source_codec({
				name,
				codec: codecLabel(refusal.detail)
			});
		case 'source-bitrate':
			return m.video_editor_export_reason_source_bitrate({
				name,
				bitrate: refusal.detail ?? ''
			});
		case 'source-hdr':
		case 'source-untagged-sd':
			return m.video_editor_export_reason_source_hdr({ name });
		case 'source-rotated':
			return m.video_editor_export_reason_source_rotated({ name });
		case 'source-cavlc':
			return m.video_editor_export_reason_source_cavlc({ name });
		case 'source-h264-profile':
		case 'source-stream-join':
			return m.video_editor_export_reason_source_h264_profile({ name });
		case 'large-cover':
			return m.video_editor_export_reason_large_cover({ name });
		case 'transition':
			return m.video_editor_export_reason_transition({ name });
		case 'frame-rate':
			return m.video_editor_export_reason_frame_rate();
		case 'clip-edited':
		case 'clip-unknown-field':
			return m.video_editor_export_reason_edited_video({ name });
		default:
			return m.video_editor_export_reason_other();
	}
}

/**
 * One sentence for a reason. `audio` phrases it as the clause after
 * "Audio is re-encoded because…".
 */
export function reasonText(
	reason: ExportReason,
	context: ReasonContext,
	mode: 'sentence' | 'audio' = 'sentence'
): string {
	if (reason.kind === 'cuts') {
		const name = itemName(reason.itemIds[0], context);
		return reason.cuts.length === 1
			? m.video_editor_export_reason_cuts_one({ name })
			: m.video_editor_export_reason_cuts({ count: reason.cuts.length });
	}
	if (reason.kind === 'splice') {
		return spliceRefusalText(reason.refusal, context);
	}
	const text = blockerText(reason.blocker, context);
	return mode === 'audio'
		? text.charAt(0).toLocaleLowerCase() + text.slice(1).replace(/\.$/u, '')
		: text;
}

export function reasonFix(
	reason: ExportReason,
	_context: ReasonContext
): { kind: ExportFixKind; label: string } | null {
	if (reason.kind === 'cuts') {
		const delta = reason.deltaSeconds;
		const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±';
		return {
			kind: 'snap-cuts',
			label: m.video_editor_export_fix_snap({
				delta: `${sign}${seconds(Math.abs(delta))} s`
			})
		};
	}
	if (reason.kind === 'splice') {
		switch (reason.refusal.fix?.kind) {
			case 'use-standard-quality':
				return {
					kind: 'use-standard-quality',
					label: m.video_editor_export_fix_standard_quality()
				};
			case 'use-high-quality':
				return {
					kind: 'use-high-quality',
					label: m.video_editor_export_fix_high_quality()
				};
			case 'use-source-size':
				return {
					kind: 'use-source-size',
					label: m.video_editor_export_fix_source_size()
				};
			case 'use-source-codec':
				return {
					kind: 'use-source-codec',
					label: m.video_editor_export_fix_codec({
						codec: codecLabel(reason.refusal.fix.codec)
					})
				};
			case 'use-container':
				return {
					kind: 'use-container',
					label: m.video_editor_export_fix_container({
						format: reason.refusal.fix.format.toUpperCase()
					})
				};
			case 'show-on-timeline':
				return {
					kind: 'show-on-timeline',
					label: m.video_editor_export_fix_show()
				};
			default:
				return null;
		}
	}
	const fix = reason.blocker.fix;
	// Only fixes that remove their reason get a button, so the list and the planner agree.
	if (fix?.kind !== 'show-on-timeline' && !fixReachesInstant(fix)) return null;
	switch (fix?.kind) {
		case 'close-gap':
			return { kind: 'close-gap', label: m.video_editor_close_gap() };
		case 'use-source-size':
			return {
				kind: 'use-source-size',
				label: m.video_editor_export_fix_source_size()
			};
		case 'use-source-codec':
			return {
				kind: 'use-source-codec',
				label: m.video_editor_export_fix_codec({
					codec: codecLabel(fix.codec)
				})
			};
		case 'use-container':
			return {
				kind: 'use-container',
				label: m.video_editor_export_fix_container({
					format: fix.format.toUpperCase()
				})
			};
		case 'use-sidecar-captions':
			return {
				kind: 'use-sidecar-captions',
				label: m.video_editor_export_fix_sidecar()
			};
		case 'show-on-timeline':
			return {
				kind: 'show-on-timeline',
				label: m.video_editor_export_fix_show()
			};
		default:
			return null;
	}
}
