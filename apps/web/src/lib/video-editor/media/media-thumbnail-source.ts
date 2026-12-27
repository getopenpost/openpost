import {
	mediaThumbnailPath,
	readBlob,
	requireWorkspaceRoot
} from '@openpost/editor-shared/workspace';
import { filmstripCache } from './filmstrip-client';
import { getMediaObjectUrl } from './media-source';
import { mediaPool } from './pool.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';

const POSTER_MAX_HEIGHT = 240;
const POSTER_TIMEOUT_MS = 6000;
const videoPosterCache = new Map<string, Blob>();
const videoPosterInFlight = new Map<string, Promise<Blob | null>>();

/** Keeps the frame an import already decoded, so its card has a picture at once. */
export function rememberMediaPoster(mediaId: string, poster: Blob): void {
	videoPosterCache.set(mediaId, poster);
}

/** Drops any cached fallback video poster so a refreshed file decodes a fresh one. */
export function clearMediaPoster(mediaId: string): void {
	videoPosterCache.delete(mediaId);
	videoPosterInFlight.delete(mediaId);
}

/** Decode a single JPEG poster frame from a playable video URL on the main thread. */
function captureVideoPosterBlob(url: string, durationSeconds: number): Promise<Blob | null> {
	if (typeof document === 'undefined') return Promise.resolve(null);
	return new Promise((resolve) => {
		const video = document.createElement('video');
		video.muted = true;
		video.playsInline = true;
		video.preload = 'auto';
		video.crossOrigin = 'anonymous';
		let settled = false;
		const finish = (blob: Blob | null) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			video.onloadeddata = null;
			video.onseeked = null;
			video.onerror = null;
			video.removeAttribute('src');
			video.load();
			resolve(blob);
		};
		const timer = setTimeout(() => finish(null), POSTER_TIMEOUT_MS);
		const captureFrame = () => {
			const width = video.videoWidth;
			const height = video.videoHeight;
			if (!width || !height) {
				finish(null);
				return;
			}
			const scale = height > POSTER_MAX_HEIGHT ? POSTER_MAX_HEIGHT / height : 1;
			const canvas = document.createElement('canvas');
			canvas.width = Math.max(1, Math.round(width * scale));
			canvas.height = Math.max(1, Math.round(height * scale));
			const ctx = canvas.getContext('2d');
			if (!ctx) {
				finish(null);
				return;
			}
			try {
				ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
				canvas.toBlob((blob) => finish(blob), 'image/jpeg', 0.8);
			} catch {
				finish(null);
			}
		};
		video.onerror = () => finish(null);
		video.onseeked = () => captureFrame();
		video.onloadeddata = () => {
			const target = durationSeconds > 0.4 ? Math.min(0.5, durationSeconds * 0.1) : 0;
			if (target > 0.01 && Math.abs(video.currentTime - target) > 0.01) {
				try {
					video.currentTime = target;
					return;
				} catch {
					// Fall through to capture the already-loaded first frame.
				}
			}
			captureFrame();
		};
		video.src = url;
	});
}

const MAX_POSTER_CAPTURES = 2;
let activePosterCaptures = 0;
const posterCaptureQueue: (() => void)[] = [];

/** Bound concurrent video elements so a large bin does not exhaust media decoders. */
async function withPosterCaptureSlot<T>(run: () => Promise<T>): Promise<T> {
	if (activePosterCaptures >= MAX_POSTER_CAPTURES) {
		await new Promise<void>((resolve) => posterCaptureQueue.push(resolve));
	}
	activePosterCaptures += 1;
	try {
		return await run();
	} finally {
		activePosterCaptures -= 1;
		posterCaptureQueue.shift()?.();
	}
}

async function copyFilmstripPoster(mediaId: string): Promise<Blob | null> {
	// Filmstrip frame URLs are revoked on eviction, so copy the frame instead of borrowing its URL.
	const url = filmstripCache.cachedFilmstrip(mediaId)?.frames[0]?.url;
	if (!url) return null;
	try {
		return await (await fetch(url)).blob();
	} catch {
		return null;
	}
}

function fallbackVideoPoster(media: MediaMetadata): Promise<Blob | null> {
	const cached = videoPosterCache.get(media.id);
	if (cached) return Promise.resolve(cached);
	const existing = videoPosterInFlight.get(media.id);
	if (existing) return existing;
	const pending = (async () => {
		const blob =
			(await copyFilmstripPoster(media.id)) ??
			(await withPosterCaptureSlot(async () => {
				// Stream cloud originals rather than downloading the whole file for one frame.
				const url =
					media.storageType === 'cloud'
						? (media.remoteUrl ?? null)
						: await getMediaObjectUrl(media);
				return url ? captureVideoPosterBlob(url, media.duration) : null;
			}));
		if (blob) videoPosterCache.set(media.id, blob);
		return blob;
	})().finally(() => {
		videoPosterInFlight.delete(media.id);
	});
	videoPosterInFlight.set(media.id, pending);
	return pending;
}

/** The stored poster of a media item: a blob from the workspace, or a URL/frame for cloud and videos. */
export async function loadMediaThumbnail(id: string): Promise<Blob | string | null> {
	const media = mediaPool.get(id);
	if (!media) return null;
	if (media.storageType === 'cloud') {
		if (media.remoteThumbnailUrl) return media.remoteThumbnailUrl;
		if (media.tags.includes('image')) return getMediaObjectUrl(media);
		if (media.tags.includes('video')) return fallbackVideoPoster(media);
		return null;
	}
	const thumbnail = await readBlob(requireWorkspaceRoot(), mediaThumbnailPath(id));
	if (thumbnail) return thumbnail;
	if (media.tags.includes('image')) return getMediaObjectUrl(media);
	if (media.tags.includes('video')) return fallbackVideoPoster(media);
	return null;
}
