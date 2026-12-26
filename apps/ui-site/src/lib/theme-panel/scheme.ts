import { standardMotion } from '@openpost/ui/themes/builtins/shared';
import {
	THEME_MOTION_RECIPE_KEYS,
	type ThemeElevationTokens,
	type ThemeManifest,
	type ThemeMotionTokens,
	type ThemeSchemeManifest
} from '@openpost/ui/themes/contracts';

/** Light and dark share every setting except their colors. */
export function inEveryScheme(
	theme: ThemeManifest,
	edit: (scheme: ThemeSchemeManifest) => Partial<ThemeSchemeManifest>
): ThemeManifest {
	const schemes = { ...theme.schemes };
	for (const appearance of theme.supportedSchemes) {
		const scheme = schemes[appearance];
		if (scheme) schemes[appearance] = { ...scheme, ...edit(scheme) };
	}
	return { ...theme, schemes };
}

export const rem = (pixels: number) => `${pixels / 16}rem`;

/** A length in pixels. */
export function pixels(length: string): number {
	const [, amount, unit] = /([\d.]+)(px|rem)$/.exec(length) ?? [];
	return Math.round(Number(amount ?? 0) * (unit === 'rem' ? 16 : 1));
}

const shadow = (card: string, popover: string, dialog: string): Partial<ThemeElevationTokens> => ({
	card,
	popover,
	dialog
});
const SHADOWS = {
	none: shadow('none', 'none', 'none'),
	soft: shadow(
		'0 6px 20px -10px oklch(0.2 0.02 60 / 0.2)',
		'0 12px 30px -18px oklch(0.18 0.02 55 / 0.38)',
		'0 24px 56px -28px oklch(0.18 0.02 55 / 0.48)'
	),
	deep: shadow(
		'0 10px 28px -10px oklch(0.2 0.02 60 / 0.34)',
		'0 16px 40px -12px oklch(0.2 0.02 60 / 0.42)',
		'0 32px 72px -20px oklch(0.2 0.02 60 / 0.56)'
	)
};
export type Shadow = keyof typeof SHADOWS;
const SHADOW_IDS: Shadow[] = ['none', 'soft', 'deep'];

export function withShadow(theme: ThemeManifest, id: Shadow): ThemeManifest {
	return inEveryScheme(theme, ({ elevation }) => ({ elevation: { ...elevation, ...SHADOWS[id] } }));
}

export function shadowOf({ elevation }: ThemeSchemeManifest): Shadow | undefined {
	return SHADOW_IDS.find((id) => SHADOWS[id].dialog === elevation.dialog);
}

const SPEEDS = { off: 0, quick: 0.6, normal: 1, slow: 1.6 };
export type Speed = keyof typeof SPEEDS;
const SPEED_IDS: Speed[] = ['off', 'quick', 'normal', 'slow'];

function paced(factor: number): ThemeMotionTokens {
	const motion = structuredClone(standardMotion);
	for (const name of THEME_MOTION_RECIPE_KEYS) {
		// A loading sign that stands still looks like a page that has stopped.
		if (name === 'loading') continue;
		motion[name].duration = `${Math.round(Number.parseFloat(motion[name].duration) * factor)}ms`;
	}
	return motion;
}

export function withSpeed(theme: ThemeManifest, id: Speed): ThemeManifest {
	return inEveryScheme(theme, () => ({ motion: paced(SPEEDS[id]) }));
}

export function speedOf({ motion }: ThemeSchemeManifest): Speed | undefined {
	return SPEED_IDS.find((id) => paced(SPEEDS[id]).entry.duration === motion.entry.duration);
}
