/**
 * Appearance for timeline surfaces drawn on canvas. CSS repaints DOM by itself;
 * a canvas has to be told when the theme, scheme, forced colors, pixel density or a loaded font change.
 */

import { createSubscriber } from 'svelte/reactivity';
import { subscribeToTheme } from '@openpost/dither/engine';

const FORCED_COLORS = '(forced-colors: active)';

let version = 0;

const subscribe = createSubscriber((update) => {
	const changed = () => {
		version += 1;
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
