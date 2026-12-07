import { m } from '#lib/paraglide/messages.js';
import type { MediaStreamInfo } from './stream-catalog';

/** "Audio 2 · English commentary · AAC · 2 ch" or "Video 1 · H264 · 1920 × 1080". */
export function streamLabel(stream: MediaStreamInfo): string {
	const number = stream.index + 1;
	const parts: string[] = [
		stream.kind === 'audio'
			? m.video_editor_track_audio_name({ number })
			: m.video_editor_stream_video({ number })
	];
	const title = [stream.language, stream.name].filter(Boolean).join(' ');
	if (title) parts.push(title);
	if (stream.codec) parts.push(stream.codec.toUpperCase());
	if (stream.kind === 'video' && stream.width && stream.height) {
		parts.push(`${stream.width} × ${stream.height}`);
	}
	if (stream.kind === 'audio' && stream.channels) {
		parts.push(m.video_editor_stream_channels({ count: stream.channels }));
	}
	return parts.join(' · ');
}
