import { getLocaleTag } from '#lib/i18n.ts';

/** Shown where a value was never measured. A measured zero is "0". */
export const NO_VALUE = '-';

/** Every digit: "12,480". For tables, links and sentences. */
export function formatCount(value: number): string {
	return new Intl.NumberFormat(getLocaleTag()).format(value);
}

/** Every digit up to 9,999, then "12.5K". For cards, charts and narrow columns. */
export function formatCompactCount(value: number): string {
	return new Intl.NumberFormat(getLocaleTag(), {
		notation: Math.abs(value) >= 10_000 ? 'compact' : 'standard',
		maximumFractionDigits: 1
	}).format(value);
}

/** A 0..1 ratio as a percentage. `digits` keeps small rates apart, `signed` reads as a change. */
export function formatRatio(
	ratio: number,
	{ digits = 0, signed = false }: { digits?: number; signed?: boolean } = {}
): string {
	return new Intl.NumberFormat(getLocaleTag(), {
		style: 'percent',
		maximumFractionDigits: digits,
		signDisplay: signed ? 'exceptZero' : 'auto'
	}).format(ratio);
}
