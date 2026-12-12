import type { components } from '#lib/api/types.js';
import {
	BUILT_IN_REVISION,
	BUILT_IN_STYLES,
	DEFAULT_BUILT_IN_THEME,
	THEME_COLOR_IDS,
	type ThemeColorId,
	type ThemeStyleId,
	type ThemeToneId
} from '@openpost/ui/themes/index';

export type ThemeReference = components['schemas']['ThemeReference'];

export const DEFAULT_THEME_REFERENCE: ThemeReference = {
	kind: 'built_in',
	id: DEFAULT_BUILT_IN_THEME.id,
	version: Number(BUILT_IN_REVISION.replace('builtin-v', ''))
};

/**
 * Split a built-in theme ID ("<style>-<color>" or "<style>-<color>-<tone>")
 * into its parts. `tone` is the background tone worn, the style's own when the
 * ID names none, and undefined for a style with no tones.
 */
export function builtInThemeParts(
	reference: ThemeReference | undefined
): { style: ThemeStyleId; color: ThemeColorId; tone: ThemeToneId | undefined } | undefined {
	if (reference?.kind !== 'built_in') return undefined;
	const [styleId, colorId = '', toneId, ...rest] = reference.id.split('-');
	const style = BUILT_IN_STYLES.find((item) => item.id === styleId);
	// SAFETY: the colour part is checked against THEME_COLOR_IDS before it is returned.
	const color = colorId as ThemeColorId;
	if (!style || !THEME_COLOR_IDS.includes(color) || rest.length > 0) return undefined;
	if (toneId === undefined) return { style: style.id, color, tone: style.tone };
	const tone = style.tones.find((item) => item.id === toneId);
	return tone ? { style: style.id, color, tone: tone.id } : undefined;
}

/** The built-in theme ID for a style, colour, and tone. The style's own tone keeps the plain ID. */
export function builtInThemeId(
	style: ThemeStyleId,
	color: ThemeColorId,
	tone: ThemeToneId | undefined
): string {
	const own = BUILT_IN_STYLES.find((item) => item.id === style)?.tone;
	return tone && tone !== own ? `${style}-${color}-${tone}` : `${style}-${color}`;
}

function builtInThemeReference(id: string, version = 1): ThemeReference {
	if (!Number.isInteger(version) || version < 1) {
		throw new Error('Built-in theme version must be a positive integer');
	}
	return { kind: 'built_in', id, version };
}

export function builtInManifestReference(id: string, revision: string): ThemeReference {
	const match = /^builtin-v([1-9]\d*)$/.exec(revision);
	if (!match) throw new Error(`Built-in theme ${id} has an invalid revision identity`);
	return builtInThemeReference(id, Number(match[1]));
}

export function themeReferenceKey(reference: ThemeReference): string {
	return `${reference.kind}:${reference.id}:${reference.version}`;
}

export function sameThemeReference(
	left: ThemeReference | undefined,
	right: ThemeReference | undefined
): boolean {
	if (!left || !right) return left === right;
	return left.kind === right.kind && left.id === right.id && left.version === right.version;
}

export function sameThemeFamily(
	left: ThemeReference | undefined,
	right: ThemeReference | undefined
): boolean {
	if (!left || !right) return left === right;
	return left.kind === right.kind && left.id === right.id;
}
