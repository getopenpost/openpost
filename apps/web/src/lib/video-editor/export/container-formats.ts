/** The one table of export containers, their mediabunny formats, extensions and MIME types. */

import {
	AUDIO_CODECS,
	AdtsOutputFormat,
	FlacOutputFormat,
	MkvOutputFormat,
	MovOutputFormat,
	Mp3OutputFormat,
	Mp4OutputFormat,
	OggOutputFormat,
	VIDEO_CODECS,
	WavOutputFormat,
	WebMOutputFormat,
	type AudioCodec,
	type OutputFormat,
	type VideoCodec
} from 'mediabunny';

export type VideoContainer = 'mp4' | 'mov' | 'webm' | 'mkv';
export type AudioContainer = 'mp3' | 'aac' | 'wav' | 'flac' | 'ogg';
export type ExportContainer = VideoContainer | AudioContainer;

export function isVideoContainer(value: string): value is VideoContainer {
	return value === 'mp4' || value === 'mov' || value === 'webm' || value === 'mkv';
}

/** A fresh mediabunny output format. Formats are cheap and hold no state until muxing. */
export function createOutputFormat(container: ExportContainer): OutputFormat {
	switch (container) {
		case 'mp4':
			return new Mp4OutputFormat();
		case 'mov':
			return new MovOutputFormat();
		case 'webm':
			return new WebMOutputFormat();
		case 'mkv':
			return new MkvOutputFormat();
		case 'mp3':
			return new Mp3OutputFormat();
		case 'aac':
			return new AdtsOutputFormat();
		case 'wav':
			return new WavOutputFormat();
		case 'flac':
			return new FlacOutputFormat();
		case 'ogg':
			return new OggOutputFormat();
	}
}

export function containerMimeType(container: ExportContainer): string {
	return createOutputFormat(container).mimeType;
}

export function containerExtension(container: ExportContainer): string {
	return container;
}

/** The container a source file is stored in, from its MIME type and name. */
export function containerForSource(
	mimeType: string | undefined,
	fileName: string
): ExportContainer {
	const type = (mimeType ?? '').toLowerCase();
	const name = fileName.toLowerCase();
	if (type.includes('mpeg') || name.endsWith('.mp3')) return 'mp3';
	if (type.includes('wav') || name.endsWith('.wav')) return 'wav';
	if (type.includes('flac') || name.endsWith('.flac')) return 'flac';
	if (type.includes('ogg') || name.endsWith('.ogg')) return 'ogg';
	if (type.includes('aac') || name.endsWith('.aac')) return 'aac';
	if (type.includes('webm') || name.endsWith('.webm')) return 'webm';
	if (type.includes('quicktime') || name.endsWith('.mov')) return 'mov';
	if (type.includes('x-matroska') || name.endsWith('.mkv')) return 'mkv';
	return 'mp4';
}

export function containerSupportsVideoCodec(
	container: ExportContainer,
	codec: VideoCodec
): boolean {
	return createOutputFormat(container).getSupportedVideoCodecs().includes(codec);
}

export function containerSupportsAudioCodec(
	container: ExportContainer,
	codec: AudioCodec
): boolean {
	return createOutputFormat(container).getSupportedAudioCodecs().includes(codec);
}

/** The codec a container gets when the editor encodes video without a request. */
export function defaultVideoCodecFor(container: VideoContainer): VideoCodec {
	return container === 'webm' ? 'vp9' : 'avc';
}

/** The codec the editor encodes mixed audio to for a video container. */
export function defaultAudioCodecFor(container: VideoContainer): AudioCodec {
	return container === 'webm' || container === 'mkv' ? 'opus' : 'aac';
}

/** The codec an audio-only container is encoded with. */
export function audioContainerCodec(container: AudioContainer): AudioCodec {
	switch (container) {
		case 'mp3':
			return 'mp3';
		case 'aac':
			return 'aac';
		case 'wav':
			return 'pcm-s16';
		case 'flac':
			return 'flac';
		case 'ogg':
			return 'opus';
	}
}

export function normalizeVideoCodec(codec: string | null | undefined): VideoCodec | null {
	if (!codec) return null;
	const normalized = codec.toLowerCase();
	if (normalized === 'h264' || normalized.startsWith('avc1') || normalized.startsWith('avc3')) {
		return 'avc';
	}
	if (normalized === 'h265' || normalized.startsWith('hvc1') || normalized.startsWith('hev1')) {
		return 'hevc';
	}
	if (normalized.startsWith('vp09')) return 'vp9';
	if (normalized.startsWith('av01')) return 'av1';
	return VIDEO_CODECS.find((candidate) => candidate === normalized) ?? null;
}

export function normalizeAudioCodec(codec: string | null | undefined): AudioCodec | null {
	if (!codec) return null;
	const normalized = codec.toLowerCase();
	if (normalized.startsWith('mp4a.40')) return 'aac';
	return AUDIO_CODECS.find((candidate) => candidate === normalized) ?? null;
}
