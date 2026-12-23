import { createVideoScrubber } from './video-scrubber';
import { previewAudioContext } from '../audio/reverse-preview-audio';

export interface PooledVideoElement {
	readonly video: HTMLVideoElement;
	readonly src: string;
	readonly scrubber: ReturnType<typeof createVideoScrubber>;
	readonly mixerGain: GainNode | null;
	privateSource: MediaElementAudioSourceNode | null;
	inUse: boolean;
	lastUsedAt: number;
}

const MAX_IDLE_PER_URL = 4;
const MAX_IDLE_TOTAL = 8;

const poolByUrl = new Map<string, PooledVideoElement[]>();
const allEntries = new Set<PooledVideoElement>();

function createPooledEntry(src: string): PooledVideoElement {
	const video = document.createElement('video');
	video.className = 'absolute object-fill';
	video.style.cssText = 'left:0;top:0;width:100%;height:100%';
	video.playsInline = true;
	video.preload = 'auto';
	video.src = src;

	let privateSource: MediaElementAudioSourceNode | null = null;
	let mixerGain: GainNode | null = null;
	try {
		const context = previewAudioContext();
		privateSource = context.createMediaElementSource(video);
		mixerGain = context.createGain();
		mixerGain.gain.value = 0;
		video.volume = 0;
		privateSource.connect(mixerGain);
	} catch {
		privateSource = null;
		mixerGain = null;
	}

	const entry: PooledVideoElement = {
		video,
		src,
		scrubber: createVideoScrubber(video),
		mixerGain,
		privateSource,
		inUse: true,
		lastUsedAt: performance.now()
	};
	allEntries.add(entry);
	const list = poolByUrl.get(src);
	if (list) list.push(entry);
	else poolByUrl.set(src, [entry]);
	return entry;
}

function disposeEntry(entry: PooledVideoElement): void {
	allEntries.delete(entry);
	const list = poolByUrl.get(entry.src);
	if (list) {
		const index = list.indexOf(entry);
		if (index >= 0) list.splice(index, 1);
		if (list.length === 0) poolByUrl.delete(entry.src);
	}
	entry.scrubber.destroy();
	try {
		entry.privateSource?.disconnect();
	} catch {
		// Node may already be disconnected during teardown.
	}
	try {
		entry.mixerGain?.disconnect();
	} catch {
		// Node may already be disconnected during teardown.
	}
	entry.video.pause();
	entry.video.remove();
	entry.video.removeAttribute('src');
	entry.video.load();
}

function trimIdlePool(url: string): void {
	const list = poolByUrl.get(url);
	if (list) {
		const idleForUrl = list
			.filter((entry) => !entry.inUse)
			.toSorted((left, right) => left.lastUsedAt - right.lastUsedAt);
		while (idleForUrl.length > MAX_IDLE_PER_URL) {
			const victim = idleForUrl.shift();
			if (victim) disposeEntry(victim);
		}
	}
	const idleAll = [...allEntries]
		.filter((entry) => !entry.inUse)
		.toSorted((left, right) => left.lastUsedAt - right.lastUsedAt);
	while (idleAll.length > MAX_IDLE_TOTAL) {
		const victim = idleAll.shift();
		if (victim) disposeEntry(victim);
	}
}

/**
 * Reuse a warm HTMLVideoElement for `src` so cuts, jumps, and scrubbing avoid
 * re-parsing large MP4 metadata and recreating decoders and audio graph nodes.
 */
export function acquirePooledVideo(src: string, targetTimeSeconds: number): PooledVideoElement {
	const list = poolByUrl.get(src);
	if (list) {
		let best: PooledVideoElement | null = null;
		let bestScore = Number.POSITIVE_INFINITY;
		for (const entry of list) {
			if (entry.inUse) continue;
			const readyPenalty = entry.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA ? 0 : 1000;
			const seekPenalty = entry.video.seeking ? 5 : 0;
			const distance = Math.abs((entry.video.currentTime || 0) - targetTimeSeconds);
			const score = readyPenalty + seekPenalty + distance;
			if (score < bestScore) {
				bestScore = score;
				best = entry;
			}
		}
		if (best) {
			best.inUse = true;
			best.lastUsedAt = performance.now();
			return best;
		}
	}
	trimIdlePool(src);
	return createPooledEntry(src);
}

/** Return a video element to the pool, keeping its decoder and metadata warm. */
export function releasePooledVideo(entry: PooledVideoElement): void {
	if (!allEntries.has(entry)) return;
	entry.inUse = false;
	entry.lastUsedAt = performance.now();
	entry.scrubber.cancel();
	if (!entry.video.paused) entry.video.pause();
	if (entry.mixerGain) entry.mixerGain.gain.value = 0;
	entry.video.volume = 0;
	entry.video.style.visibility = '';
	delete entry.video.dataset.proxyPreview;
	delete entry.video.dataset.transitionHold;
	delete entry.video.dataset.transitionSourceRamp;
	entry.video.remove();
	trimIdlePool(entry.src);
}

/** Dispose every pooled element backed by `src`, e.g. before revoking a blob URL. */
export function releasePooledVideosForUrl(src: string): void {
	const list = poolByUrl.get(src);
	if (!list) return;
	for (const entry of [...list]) {
		disposeEntry(entry);
	}
}

export function clearVideoPool(): void {
	for (const entry of [...allEntries]) {
		disposeEntry(entry);
	}
}
