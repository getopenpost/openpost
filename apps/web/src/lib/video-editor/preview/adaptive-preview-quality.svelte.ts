/** Reactive runtime that applies the pure adaptive quality planner to live playback. */
import {
	type AdaptivePreviewQualityState,
	createAdaptivePreviewQualityState,
	previewFrameBudgetMs,
	updateAdaptivePreviewQuality,
	type PreviewRenderScale
} from './adaptive-preview-quality';

// Samples arrive every playback frame; only the quality cap is reactive, so
// readers update when the cap changes, not per frame.
let adaptive: AdaptivePreviewQualityState = createAdaptivePreviewQualityState();
let lastFrame: { frame: number; atMs: number } | null = null;
let qualityCap = $state<PreviewRenderScale>(adaptive.qualityCap);

function setAdaptive(next: AdaptivePreviewQualityState): void {
	adaptive = next;
	qualityCap = next.qualityCap;
}

export const adaptivePreviewQuality = {
	get scale(): PreviewRenderScale {
		return qualityCap;
	},
	get frameTimeEmaMs(): number {
		return adaptive.frameTimeEmaMs;
	},
	recordFrame(frame: number, atMs: number, fps: number, playbackRate: number): void {
		const previous = lastFrame;
		lastFrame = { frame, atMs };
		if (!previous || previous.frame === frame || atMs <= previous.atMs) return;
		const frameDelta = Math.max(1, Math.abs(frame - previous.frame));
		const result = updateAdaptivePreviewQuality({
			state: adaptive,
			sampleMsPerFrame: (atMs - previous.atMs) / frameDelta,
			frameBudgetMs: previewFrameBudgetMs(fps, playbackRate),
			nowMs: atMs
		});
		setAdaptive(result.state);
	},
	reset(): void {
		setAdaptive(createAdaptivePreviewQualityState());
		lastFrame = null;
	},
	__setScaleForTesting(scale: PreviewRenderScale): void {
		setAdaptive(createAdaptivePreviewQualityState(scale));
	}
};
