import { browser } from '$app/environment';
import {
	buildPreviewDiagnosticReport,
	emptyPreviewFrameSampleState,
	previewHealth,
	recordPreviewFrameSample,
	type PreviewDiagnosticSnapshot,
	type PreviewRenderPath,
	type PreviewRenderSource
} from './diagnostics';

const STORAGE_KEY = 'openpost-video-editor-diagnostics';

interface StoredDiagnosticSettings {
	performanceOverlay?: boolean;
	clipTimingOverlay?: boolean;
}

function readStoredSettings(): StoredDiagnosticSettings {
	if (!browser) return {};
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
		if (!parsed || typeof parsed !== 'object') return {};
		return {
			performanceOverlay:
				'performanceOverlay' in parsed && typeof parsed.performanceOverlay === 'boolean'
					? parsed.performanceOverlay
					: undefined,
			clipTimingOverlay:
				'clipTimingOverlay' in parsed && typeof parsed.clipTimingOverlay === 'boolean'
					? parsed.clipTimingOverlay
					: undefined
		};
	} catch {
		return {};
	}
}

const stored = readStoredSettings();
const overlays = $state({
	performance: stored.performanceOverlay ?? false,
	clipTiming: stored.clipTimingOverlay ?? false
});
// Samples and runtime counters change every playback frame. They live in plain
// objects and publish to readers at most every PUBLISH_INTERVAL_MS while
// playing (immediately otherwise), so the diagnostics UI never re-renders per frame.
const PUBLISH_INTERVAL_MS = 500;
let frameSamples = emptyPreviewFrameSampleState();
let revision = $state(0);
let publishCount = 0;
let lastPublishAt = Number.NEGATIVE_INFINITY;
let publishTimer: ReturnType<typeof setTimeout> | null = null;
let cachedSnapshot: { revision: number; value: PreviewDiagnosticSnapshot } | null = null;

interface PreviewRuntimeState {
	playing: boolean;
	targetFps: number;
	playbackRate: number;
	renderPath: PreviewRenderPath;
	renderSource: PreviewRenderSource;
	transitionSessionActive: boolean;
	transitionSessionCount: number;
	transitionLastPrepareMs: number;
	reverseWindowSkips: number;
	renderTimeMs: number | null;
	renderWidth: number;
	renderHeight: number;
	activeLayers: number;
	qualityMode: 'auto' | 'full';
	qualityScale: number;
	readyProxies: number;
	pendingProxies: number;
	webgl2Ready: boolean;
	webgpuTransitionsReady: boolean;
	lastFallback: string | null;
}

const runtime: PreviewRuntimeState = {
	playing: false,
	targetFps: 30,
	playbackRate: 1,
	renderPath: 'direct',
	renderSource: 'player',
	transitionSessionActive: false,
	transitionSessionCount: 0,
	transitionLastPrepareMs: 0,
	reverseWindowSkips: 0,
	renderTimeMs: null,
	renderWidth: 0,
	renderHeight: 0,
	activeLayers: 0,
	qualityMode: 'auto',
	qualityScale: 1,
	readyProxies: 0,
	pendingProxies: 0,
	webgl2Ready: false,
	webgpuTransitionsReady: false,
	lastFallback: null
};

function publishNow(): void {
	if (publishTimer !== null) clearTimeout(publishTimer);
	publishTimer = null;
	lastPublishAt = performance.now();
	revision = ++publishCount;
}

function changed(): void {
	if (!runtime.playing) {
		publishNow();
		return;
	}
	if (publishTimer !== null) return;
	const wait = PUBLISH_INTERVAL_MS - (performance.now() - lastPublishAt);
	if (wait <= 0) publishNow();
	else publishTimer = setTimeout(publishNow, wait);
}

function persist(): void {
	if (!browser) return;
	try {
		localStorage.setItem(
			STORAGE_KEY,
			JSON.stringify({
				performanceOverlay: overlays.performance,
				clipTimingOverlay: overlays.clipTiming
			})
		);
	} catch {
		// Overlays still work for this session when storage is blocked.
	}
}

function snapshot(): PreviewDiagnosticSnapshot {
	const current = revision;
	if (cachedSnapshot?.revision === current) return cachedSnapshot.value;
	const value: PreviewDiagnosticSnapshot = {
		...runtime,
		frameTimeEmaMs: frameSamples.frameTimeEmaMs,
		frameBudgetMs: frameSamples.frameBudgetMs,
		samples: frameSamples.samples,
		skippedFrames: frameSamples.skippedFrames
	};
	cachedSnapshot = { revision: current, value };
	return value;
}

export const previewDiagnostics = {
	get performanceOverlay(): boolean {
		return overlays.performance;
	},
	get clipTimingOverlay(): boolean {
		return overlays.clipTiming;
	},
	get snapshot(): PreviewDiagnosticSnapshot {
		return snapshot();
	},
	get health() {
		return previewHealth(snapshot());
	},
	setPerformanceOverlay(enabled: boolean): void {
		overlays.performance = enabled;
		persist();
	},
	setClipTimingOverlay(enabled: boolean): void {
		overlays.clipTiming = enabled;
		persist();
	},
	setPlaying(playing: boolean): void {
		runtime.playing = playing;
		if (!playing) {
			frameSamples = { ...frameSamples, lastFrame: null, lastAtMs: null };
			publishNow();
		}
	},
	recordFrame(frame: number, atMs: number, fps: number, playbackRate: number): void {
		runtime.targetFps = fps;
		runtime.playbackRate = playbackRate;
		frameSamples = recordPreviewFrameSample(frameSamples, { frame, atMs, fps, playbackRate });
		changed();
	},
	recordRender(renderTimeMs: number | null, fallback: string | null): void {
		runtime.renderTimeMs = renderTimeMs;
		runtime.lastFallback = fallback;
		changed();
	},
	setRenderSource(source: PreviewRenderSource): void {
		runtime.renderSource = source;
		changed();
	},
	/**
	 * Mirror a transition session into diagnostics. The session count
	 * advances on the inactive→active edge so scrubbing inside one window
	 * counts once, matching FreeCut's transitionSessionCount.
	 */
	recordTransitionSession(active: boolean, prepareMs = 0): void {
		if (active && !runtime.transitionSessionActive) runtime.transitionSessionCount += 1;
		runtime.transitionSessionActive = active;
		if (prepareMs > 0) runtime.transitionLastPrepareMs = prepareMs;
		changed();
	},
	recordReverseWindowSkip(): void {
		runtime.reverseWindowSkips += 1;
		changed();
	},
	setGpuStatus(webgl2Ready: boolean, webgpuTransitionsReady: boolean): void {
		runtime.webgl2Ready = webgl2Ready;
		runtime.webgpuTransitionsReady = webgpuTransitionsReady;
		changed();
	},
	updateRuntime(input: {
		renderPath: PreviewRenderPath;
		renderWidth: number;
		renderHeight: number;
		activeLayers: number;
		qualityMode: 'auto' | 'full';
		qualityScale: number;
		readyProxies: number;
		pendingProxies: number;
		webgl2Ready: boolean;
		webgpuTransitionsReady: boolean;
	}): void {
		Object.assign(runtime, input);
		changed();
	},
	resetCounters(): void {
		frameSamples = emptyPreviewFrameSampleState();
		runtime.renderTimeMs = null;
		runtime.lastFallback = null;
		runtime.renderSource = 'player';
		runtime.transitionSessionActive = false;
		runtime.transitionSessionCount = 0;
		runtime.transitionLastPrepareMs = 0;
		runtime.reverseWindowSkips = 0;
		publishNow();
	},
	report(): string {
		return buildPreviewDiagnosticReport(snapshot());
	}
};
