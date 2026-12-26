import type { components } from '#lib/api/types.js';
import {
	BUILT_IN_REVISION,
	BUILT_IN_STYLES,
	DEFAULT_BUILT_IN_THEME,
	THEME_COLOR_IDS,
	type ThemeColorId,
	type ThemeManifest,
	type ThemeStyleId,
	type ThemeToneId
} from '@openpost/ui/themes/index';
import { m } from '#lib/paraglide/messages.js';

export type ThemeReference = components['schemas']['ThemeReference'];

/** One theme someone can point at or pick, named the way its own control names it. */
export interface ThemeChoice {
	label: string;
	reference: ThemeReference;
	manifest: ThemeManifest;
}

/**
 * Pointing at a choice, or reaching it by keyboard, tries it on. A finger only picks. Another style
 * can move the page under a still pointer, so only real movement counts, never enter or leave.
 */
export function themeChoiceTryOn(choice: ThemeChoice, onTry: (choice: ThemeChoice | null) => void) {
	return {
		onpointermove: (event: PointerEvent) => {
			if (event.pointerType !== 'touch') onTry(choice);
		},
		onfocus: (event: FocusEvent & { currentTarget: HTMLElement }) => {
			if (event.currentTarget.matches(':focus-visible')) onTry(choice);
		},
		onblur: () => onTry(null)
	};
}

/** Arrow keys move between the choices of one radio group without picking one. */
export function moveThemeChoiceFocus(event: KeyboardEvent & { currentTarget: HTMLElement }) {
	const rtl = document.documentElement.dir === 'rtl';
	const forward = event.key === 'ArrowDown' || event.key === (rtl ? 'ArrowLeft' : 'ArrowRight');
	const back = event.key === 'ArrowUp' || event.key === (rtl ? 'ArrowRight' : 'ArrowLeft');
	if (!forward && !back) return;
	event.preventDefault();
	const choices = [
		...(event.currentTarget
			.closest('[role=radiogroup]')
			?.querySelectorAll<HTMLElement>('[role=radio]') ?? [])
	];
	const index = choices.indexOf(event.currentTarget);
	choices[(index + (forward ? 1 : -1) + choices.length) % choices.length]?.focus();
}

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

export function themeUsage(workspaces: number): string {
	if (workspaces === 0) return m.theme_studio_unused();
	return workspaces === 1
		? m.theme_studio_used_by_one()
		: m.theme_studio_used_by({ count: workspaces });
}
