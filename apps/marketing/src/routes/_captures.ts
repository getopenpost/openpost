/**
 * Product captures, by name. Every path is written out in full on purpose: the asset
 * manifest check (scripts/asset-surfaces.mjs) reads this source for literal `/assets/` paths,
 * so a path built from a template would not be copied into the site.
 */
export type Capture = {
	light: string;
	dark: string;
	/** Narrower copies of the same capture, where they exist. */
	lightSrcset?: string;
	darkSrcset?: string;
};

export const captures = {
	main: {
		light: '/assets/screenshots/main-light.webp',
		dark: '/assets/screenshots/main-dark.webp',
		lightSrcset:
			'/assets/screenshots/main-light-768.webp 768w, /assets/screenshots/main-light-1536.webp 1536w',
		darkSrcset:
			'/assets/screenshots/main-dark-768.webp 768w, /assets/screenshots/main-dark-1536.webp 1536w'
	},
	'image-editor': {
		light: '/assets/screenshots/image-editor-light.webp',
		dark: '/assets/screenshots/image-editor-dark.webp',
		lightSrcset:
			'/assets/screenshots/image-editor-light-768.webp 768w, /assets/screenshots/image-editor-light-1536.webp 1536w',
		darkSrcset:
			'/assets/screenshots/image-editor-dark-768.webp 768w, /assets/screenshots/image-editor-dark-1536.webp 1536w'
	},
	'video-editor': {
		light: '/assets/screenshots/video-editor-light.webp',
		dark: '/assets/screenshots/video-editor-dark.webp',
		lightSrcset:
			'/assets/screenshots/video-editor-light-768.webp 768w, /assets/screenshots/video-editor-light-1536.webp 1536w',
		darkSrcset:
			'/assets/screenshots/video-editor-dark-768.webp 768w, /assets/screenshots/video-editor-dark-1536.webp 1536w'
	},
	calendar: {
		light: '/assets/screenshots/calendar-light.webp',
		dark: '/assets/screenshots/calendar-dark.webp'
	},
	'calendar-detail': {
		light: '/assets/screenshots/calendar-detail-light.webp',
		dark: '/assets/screenshots/calendar-detail-dark.webp',
		lightSrcset:
			'/assets/screenshots/calendar-detail-light-768.webp 768w, /assets/screenshots/calendar-detail-light-1536.webp 1536w',
		darkSrcset:
			'/assets/screenshots/calendar-detail-dark-768.webp 768w, /assets/screenshots/calendar-detail-dark-1536.webp 1536w'
	},
	analytics: {
		light: '/assets/screenshots/analytics-light.webp',
		dark: '/assets/screenshots/analytics-dark.webp'
	},
	'analytics-detail': {
		light: '/assets/screenshots/analytics-detail-light.webp',
		dark: '/assets/screenshots/analytics-detail-dark.webp',
		lightSrcset:
			'/assets/screenshots/analytics-detail-light-768.webp 768w, /assets/screenshots/analytics-detail-light-1536.webp 1536w',
		darkSrcset:
			'/assets/screenshots/analytics-detail-dark-768.webp 768w, /assets/screenshots/analytics-detail-dark-1536.webp 1536w'
	},
	media: {
		light: '/assets/screenshots/media-light.webp',
		dark: '/assets/screenshots/media-dark.webp'
	},
	workflows: {
		light: '/assets/screenshots/workflows-light.webp',
		dark: '/assets/screenshots/workflows-dark.webp'
	},
	'workflows-detail': {
		light: '/assets/screenshots/workflows-detail-light.webp',
		dark: '/assets/screenshots/workflows-detail-dark.webp'
	},
	ideas: {
		light: '/assets/screenshots/ideas-light.webp',
		dark: '/assets/screenshots/ideas-dark.webp',
		lightSrcset:
			'/assets/screenshots/ideas-light-768.webp 768w, /assets/screenshots/ideas-light-1536.webp 1536w',
		darkSrcset:
			'/assets/screenshots/ideas-dark-768.webp 768w, /assets/screenshots/ideas-dark-1536.webp 1536w'
	},
	inbox: {
		light: '/assets/screenshots/inbox-light.webp',
		dark: '/assets/screenshots/inbox-dark.webp',
		lightSrcset:
			'/assets/screenshots/inbox-light-768.webp 768w, /assets/screenshots/inbox-light-1536.webp 1536w',
		darkSrcset:
			'/assets/screenshots/inbox-dark-768.webp 768w, /assets/screenshots/inbox-dark-1536.webp 1536w'
	},
	'review-inbox': {
		light: '/assets/screenshots/review-inbox-light.webp',
		dark: '/assets/screenshots/review-inbox-dark.webp',
		lightSrcset:
			'/assets/screenshots/review-inbox-light-768.webp 768w, /assets/screenshots/review-inbox-light-1536.webp 1536w',
		darkSrcset:
			'/assets/screenshots/review-inbox-dark-768.webp 768w, /assets/screenshots/review-inbox-dark-1536.webp 1536w'
	},
	team: {
		light: '/assets/screenshots/team-light.webp',
		dark: '/assets/screenshots/team-dark.webp'
	},
	'mobile-phone-today': {
		light: '/assets/screenshots/mobile-phone-today-light.webp',
		dark: '/assets/screenshots/mobile-phone-today-dark.webp'
	},
	'mobile-phone-calendar': {
		light: '/assets/screenshots/mobile-phone-calendar-light.webp',
		dark: '/assets/screenshots/mobile-phone-calendar-dark.webp'
	},
	'mobile-phone-inbox': {
		light: '/assets/screenshots/mobile-phone-inbox-light.webp',
		dark: '/assets/screenshots/mobile-phone-inbox-dark.webp'
	},
	'mobile-phone-analytics': {
		light: '/assets/screenshots/mobile-phone-analytics-light.webp',
		dark: '/assets/screenshots/mobile-phone-analytics-dark.webp'
	}
} as const satisfies Record<string, Capture>;

export type CaptureName = keyof typeof captures;

/** The `srcset` for one theme: the narrower copies, then the full capture at its own width. */
function captureSrcset(name: CaptureName, theme: 'light' | 'dark', fullWidth: number) {
	const capture: Capture = captures[name];
	const narrower = theme === 'light' ? capture.lightSrcset : capture.darkSrcset;
	return [narrower, `${capture[theme]} ${fullWidth}w`].filter(Boolean).join(', ');
}

export function screenshotSources(name: CaptureName, sizes: string) {
	const capture: Capture = captures[name];
	return {
		lightSrc: capture.light,
		darkSrc: capture.dark,
		lightSrcset: capture.lightSrcset && captureSrcset(name, 'light', 2880),
		darkSrcset: capture.darkSrcset && captureSrcset(name, 'dark', 2880),
		sizes: capture.lightSrcset ? sizes : undefined
	};
}
