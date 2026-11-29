export interface ProjectCreationSettings {
	width: number;
	height: number;
	fps: number;
}

export type ProjectPresetId =
	| 'youtube-1080p'
	| 'vertical-9-16'
	| 'instagram-square'
	| 'instagram-portrait';

export interface ProjectPreset extends ProjectCreationSettings {
	id: ProjectPresetId;
}

/** Canvas size used when a project or item carries no dimensions of its own. */
export const DEFAULT_PROJECT_WIDTH = 1920;
export const DEFAULT_PROJECT_HEIGHT = 1080;

export const DEFAULT_PROJECT_CREATION_SETTINGS: ProjectCreationSettings = {
	width: 1920,
	height: 1080,
	fps: 30
};

/** The formats offered on the start page, the New video dialog and Project settings. */
export const PROJECT_PRESETS: readonly ProjectPreset[] = [
	{ id: 'youtube-1080p', ...DEFAULT_PROJECT_CREATION_SETTINGS },
	{ id: 'vertical-9-16', width: 1080, height: 1920, fps: 30 },
	{ id: 'instagram-square', width: 1080, height: 1080, fps: 30 },
	{ id: 'instagram-portrait', width: 1080, height: 1350, fps: 30 }
] as const;

/** The preset whose canvas matches these dimensions, ignoring frame rate. */
export function matchProjectPreset(width: number, height: number): ProjectPreset | undefined {
	return PROJECT_PRESETS.find((preset) => preset.width === width && preset.height === height);
}

export const PROJECT_FPS_OPTIONS = [24, 25, 30, 50, 60] as const;
export const MIN_PROJECT_WIDTH = 320;
export const MAX_PROJECT_WIDTH = 7680;
export const MIN_PROJECT_HEIGHT = 240;
export const MAX_PROJECT_HEIGHT = 4320;

export function isValidProjectCreationSettings(
	settings: ProjectCreationSettings
): settings is ProjectCreationSettings {
	return (
		Number.isInteger(settings.width) &&
		settings.width >= MIN_PROJECT_WIDTH &&
		settings.width <= MAX_PROJECT_WIDTH &&
		Number.isInteger(settings.height) &&
		settings.height >= MIN_PROJECT_HEIGHT &&
		settings.height <= MAX_PROJECT_HEIGHT &&
		PROJECT_FPS_OPTIONS.some((fps) => fps === settings.fps)
	);
}

/** Reduced aspect ratio, for example 1080x1920 is "9:16". */
export function formatProjectAspectRatio(width: number, height: number): string {
	function greatestCommonDivisor(left: number, right: number): number {
		return right === 0 ? left : greatestCommonDivisor(right, left % right);
	}
	const divisor = greatestCommonDivisor(width, height);
	return `${width / divisor}:${height / divisor}`;
}
