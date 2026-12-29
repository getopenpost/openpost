/**
 * Appearance for timeline surfaces drawn on canvas. CSS repaints DOM by itself;
 * a canvas has to be told when the theme, scheme, forced colors, pixel density or a loaded font change.
 */

import { createSubscriber } from 'svelte/reactivity';
import { subscribeToTheme } from '@openpost/dither/engine';

const FORCED_COLORS = '(forced-colors: active)';

let version = 0;

export interface TimelineClipColors {
	audio: string;
	text: string;
	image: string;
	adjustment: string;
	video: string;
	accent: string;
}

let cachedClipColorsTheme = -1;
let cachedClipColors: TimelineClipColors | null = null;
let cachedWaveformTheme = -1;
let cachedWaveformColor = '';

function resetColorCaches(): void {
	cachedClipColorsTheme = -1;
	cachedClipColors = null;
	cachedWaveformTheme = -1;
	cachedWaveformColor = '';
}

const subscribe = createSubscriber((update) => {
	const changed = () => {
		version += 1;
		resetColorCaches();
		update();
	};
	const unsubscribeTheme = subscribeToTheme(changed);
	let density: MediaQueryList | null = null;
	const onDensity = () => {
		watchDensity();
		changed();
	};
	const watchDensity = () => {
		density?.removeEventListener('change', onDensity);
		density = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
		density.addEventListener('change', onDensity);
	};
	watchDensity();
	const forcedColors = window.matchMedia(FORCED_COLORS);
	forcedColors.addEventListener('change', changed);
	document.fonts.addEventListener('loadingdone', changed);
	return () => {
		unsubscribeTheme();
		forcedColors.removeEventListener('change', changed);
		document.fonts.removeEventListener('loadingdone', changed);
		density?.removeEventListener('change', onDensity);
		// Nobody watched from here on, so colors cached for this version are stale.
		version += 1;
		resetColorCaches();
	};
});

/** The text color of a high contrast mode, which the browser only applies to DOM text by itself. */
export function forcedTextColor(): string | null {
	return window.matchMedia(FORCED_COLORS).matches ? 'CanvasText' : null;
}

/** Changes with the theme, scheme, forced colors, pixel density and fonts. Read it in the effect that draws. */
export function canvasThemeVersion(): number {
	subscribe();
	return version;
}

function resolveThemeFallbackText(style: CSSStyleDeclaration): string {
	return (
		forcedTextColor() ??
		(style.getPropertyValue('--video-editor-text').trim() ||
			style.getPropertyValue('--foreground').trim() ||
			style.color ||
			'CanvasText')
	);
}

/** Shared timeline clip palette cached per canvas theme version and invalidated on theme changes. */
export function resolveTimelineClipColors(node: HTMLElement): TimelineClipColors {
	const theme = canvasThemeVersion();
	if (cachedClipColors && cachedClipColorsTheme === theme) return cachedClipColors;
	const style = getComputedStyle(node);
	const fallbackText = resolveThemeFallbackText(style);
	cachedClipColors = {
		audio: style.getPropertyValue('--video-editor-clip-audio').trim() || '#3b82f6',
		text: style.getPropertyValue('--video-editor-clip-text').trim() || '#a855f7',
		image: style.getPropertyValue('--video-editor-clip-image').trim() || '#10b981',
		adjustment: style.getPropertyValue('--video-editor-clip-adjustment').trim() || '#eab308',
		video: style.getPropertyValue('--video-editor-clip-video').trim() || '#f97316',
		accent:
			style.getPropertyValue('--video-editor-accent-strong').trim() ||
			style.getPropertyValue('--video-editor-accent').trim() ||
			fallbackText
	};
	cachedClipColorsTheme = theme;
	return cachedClipColors;
}

/** Clip waveform ink resolved from theme tokens, cached per canvas theme version. */
export function resolveWaveformColor(node: HTMLElement): string {
	const theme = canvasThemeVersion();
	if (cachedWaveformColor && cachedWaveformTheme === theme) return cachedWaveformColor;
	const style = getComputedStyle(node);
	cachedWaveformColor =
		style.getPropertyValue('--video-editor-clip-label').trim() || resolveThemeFallbackText(style);
	cachedWaveformTheme = theme;
	return cachedWaveformColor;
}
