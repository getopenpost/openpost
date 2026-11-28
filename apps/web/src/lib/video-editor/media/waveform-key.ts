/**
 * The cache key for a media item's waveform: the media id for its primary audio
 * stream, or the id with the stream for a clip that plays another audio stream.
 */
export function waveformKey(mediaId: string, audioStreamIndex?: number): string {
	return audioStreamIndex === undefined ? mediaId : `${mediaId}~a${audioStreamIndex}`;
}

export function parseWaveformKey(key: string): { mediaId: string; audioStreamIndex?: number } {
	const match = /^(.*)~a(\d+)$/u.exec(key);
	return match ? { mediaId: match[1]!, audioStreamIndex: Number(match[2]) } : { mediaId: key };
}
