/**
 * Scrub, nudge and number formatting math for editor-density controls.
 *
 * Contract (shared by ScrubField, NumberControl, labels that scrub and Knob):
 * - Steps are counted from the pixel where the press started: 1 step per 4px.
 *   Returning the pointer to the press pixel restores the exact start value.
 * - Shift multiplies the stride x10, Alt/Option slows it to x0.1, for drags
 *   and for arrow keys alike. PageUp/PageDown move 10 steps.
 * - Results drop floating-point noise (0.1 + 0.2 reads 0.3) and clamp to the
 *   provided bounds.
 * - Every field formats with the interface locale's decimal separator and
 *   Latin digits, without grouping, so values read the same in every row.
 *   Parsing accepts the locale separator, '.', ',', the Unicode minus and
 *   Arabic-Indic digits, and ignores the field's own unit suffix.
 */

const SCRUB_PX_PER_STEP = 4;
const SCRUB_SHIFT_MULTIPLIER = 10;
const SCRUB_ALT_MULTIPLIER = 0.1;

export interface ScrubModifiers {
	shift?: boolean;
	alt?: boolean;
}

function strideMultiplier(modifiers: ScrubModifiers = {}): number {
	let multiplier = 1;
	if (modifiers.shift) multiplier *= SCRUB_SHIFT_MULTIPLIER;
	if (modifiers.alt) multiplier *= SCRUB_ALT_MULTIPLIER;
	return multiplier;
}

/** Removes binary floating-point noise from a stepped result. */
function denoise(value: number): number {
	return Math.round(value * 1e9) / 1e9;
}

/** Whole steps for a horizontal drag distance, counted from the press pixel. */
export function stepsFromPixels(distancePx: number, modifiers: ScrubModifiers = {}): number {
	const raw = (distancePx / SCRUB_PX_PER_STEP) * strideMultiplier(modifiers);
	return Math.sign(raw) * Math.round(Math.abs(raw));
}

/** Value after scrubbing `distancePx` from `startValue`. Distance 0 returns start exactly. */
export function scrubValue(
	startValue: number,
	distancePx: number,
	step: number,
	modifiers: ScrubModifiers = {},
	min?: number,
	max?: number
): number {
	const steps = stepsFromPixels(distancePx, modifiers);
	if (steps === 0) return clampValue(startValue, min, max);
	return clampValue(denoise(startValue + steps * step), min, max);
}

/** Keyboard nudge: one step in `direction` (+1/-1), Shift x10, Alt x0.1. */
export function nudgeValue(
	current: number,
	direction: 1 | -1,
	step: number,
	modifiers: ScrubModifiers = {},
	min?: number,
	max?: number
): number {
	return clampValue(denoise(current + direction * step * strideMultiplier(modifiers)), min, max);
}

export function clampValue(value: number, min?: number, max?: number): number {
	if (min !== undefined && value < min) return min;
	if (max !== undefined && value > max) return max;
	return value;
}

/** Decimal places a step needs to display exactly (1 -> 0, 0.05 -> 2). */
export function decimalsForStep(step: number): number {
	if (!Number.isFinite(step) || step <= 0) return 0;
	const text = String(step);
	const exponent = /e-(\d+)$/.exec(text);
	if (exponent) return Number(exponent[1]);
	const dot = text.indexOf('.');
	return dot === -1 ? 0 : text.length - dot - 1;
}

const formatters = new Map<string, Intl.NumberFormat>();

function formatter(precision: number, locale: string | undefined): Intl.NumberFormat {
	const key = `${locale ?? ''}|${precision}`;
	let cached = formatters.get(key);
	if (!cached) {
		cached = new Intl.NumberFormat(locale, {
			minimumFractionDigits: precision,
			maximumFractionDigits: precision,
			useGrouping: false,
			numberingSystem: 'latn'
		});
		formatters.set(key, cached);
	}
	return cached;
}

/** Fixed-precision display in the interface locale that never renders "-0". */
export function formatNumber(value: number, precision: number, locale?: string): string {
	const rounded = Number(value.toFixed(precision));
	return formatter(precision, locale).format(rounded === 0 ? 0 : rounded);
}

const ARABIC_INDIC_ZERO = 0x0660;
const EXTENDED_ARABIC_INDIC_ZERO = 0x06f0;

function latinDigits(raw: string): string {
	return raw.replace(/[٠-٩۰-۹]/g, (digit) => {
		const code = digit.charCodeAt(0);
		const zero =
			code >= EXTENDED_ARABIC_INDIC_ZERO ? EXTENDED_ARABIC_INDIC_ZERO : ARABIC_INDIC_ZERO;
		return String(code - zero);
	});
}

/** Parse typed input; null when empty or not a finite number. */
export function parseNumber(raw: string, options: { unit?: string } = {}): number | null {
	let text = latinDigits(raw).trim();
	const unit = options.unit?.trim();
	if (unit && text.toLowerCase().endsWith(unit.toLowerCase())) {
		text = text.slice(0, -unit.length).trim();
	}
	text = text
		.replace(/[−‒–]/g, '-')
		.replace(/[٫,]/g, '.')
		.replace(/[\s  ]/g, '');
	if (text === '' || !/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(text)) return null;
	const parsed = Number(text);
	return Number.isFinite(parsed) ? parsed : null;
}
