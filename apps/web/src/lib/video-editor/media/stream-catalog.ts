/**
 * Every video and audio stream in a media file, for the media info popover and
 * the clip inspector's "Source track" choice. Indexes count within their kind,
 * the same numbering `item.audioStreamIndex` and `item.videoStreamIndex` use.
 */
import type { MediaMetadata } from '@openpost/editor-shared/media';
import { resolveMediaBlob } from './resolve-media-blob';

export interface MediaStreamInfo {
	kind: 'video' | 'audio';
	index: number;
	codec: string | null;
	/** Language code when the file names one (`und` is left out). */
	language?: string;
	/** Track title from the file, when it has one. */
	name?: string;
	width?: number;
	height?: number;
	sampleRate?: number;
	channels?: number;
	/** The stream players pick by default. */
	primary: boolean;
}

const catalogs = new Map<string, Promise<MediaStreamInfo[]>>();

async function readCatalog(media: MediaMetadata): Promise<MediaStreamInfo[]> {
	const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny');
	const input = new Input({
		formats: ALL_FORMATS,
		source: new BlobSource(await resolveMediaBlob(media))
	});
	try {
		const [videoTracks, audioTracks, primaryVideo, primaryAudio] = await Promise.all([
			input.getVideoTracks(),
			input.getAudioTracks(),
			input.getPrimaryVideoTrack(),
			input.getPrimaryAudioTrack()
		]);
		const label = (track: {
			languageCode: string;
			name: string | null;
		}): Pick<MediaStreamInfo, 'language' | 'name'> => {
			const named: Pick<MediaStreamInfo, 'language' | 'name'> = {};
			if (track.languageCode && track.languageCode !== 'und') named.language = track.languageCode;
			if (track.name) named.name = track.name;
			return named;
		};
		return [
			...videoTracks.map((track, index) => ({
				kind: 'video' as const,
				index,
				codec: track.codec,
				width: track.displayWidth,
				height: track.displayHeight,
				primary: track === primaryVideo,
				...label(track)
			})),
			...audioTracks.map((track, index) => ({
				kind: 'audio' as const,
				index,
				codec: track.codec,
				sampleRate: track.sampleRate,
				channels: track.numberOfChannels,
				primary: track === primaryAudio,
				...label(track)
			}))
		];
	} finally {
		input.dispose();
	}
}

/** The file's streams, read once per media item per session. */
export function mediaStreams(media: MediaMetadata): Promise<MediaStreamInfo[]> {
	let catalog = catalogs.get(media.id);
	if (!catalog) {
		catalog = readCatalog(media);
		catalogs.set(media.id, catalog);
		catalog.catch(() => catalogs.delete(media.id));
	}
	return catalog;
}
