import type { components } from '#lib/api/types.js';
import {
	BUILT_IN_REVISION,
	DEFAULT_BUILT_IN_THEME,
	THEME_COLOR_IDS,
	THEME_STYLE_IDS,
	type ThemeColorId,
	type ThemeStyleId
} from '#lib/themes/index.ts';

export type ThemeReference = components['schemas']['ThemeReference'];

export const DEFAULT_THEME_REFERENCE: ThemeReference = {
	kind: 'built_in',
	id: DEFAULT_BUILT_IN_THEME.id,
	version: Number(BUILT_IN_REVISION.replace('builtin-v', ''))
};

/** Split a built-in theme ID ("<style>-<color>") into its style and colour. */
export function builtInThemeParts(
	reference: ThemeReference | undefined
): { style: ThemeStyleId; color: ThemeColorId } | undefined {
	if (reference?.kind !== 'built_in') return undefined;
	const separator = reference.id.indexOf('-');
	// SAFETY: the style part is checked against THEME_STYLE_IDS before it is returned.
	const style = reference.id.slice(0, separator) as ThemeStyleId;
	// SAFETY: the colour part is checked against THEME_COLOR_IDS before it is returned.
	const color = reference.id.slice(separator + 1) as ThemeColorId;
	if (!THEME_STYLE_IDS.includes(style) || !THEME_COLOR_IDS.includes(color)) return undefined;
	return { style, color };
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
