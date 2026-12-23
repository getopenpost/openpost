import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';

/** How a result compares with what the account usually gets, or '' when that is unknown. */
export function comparedWithUsual(value: number, usual: { value: number } | undefined): string {
	if (!usual || usual.value <= 0) return '';
	const ratio = value / usual.value;
	if (ratio >= 1.25) {
		const times = new Intl.NumberFormat(getLocaleTag(), {
			maximumFractionDigits: ratio >= 10 ? 0 : 1
		});
		return m.analytics_times_usual({ times: times.format(ratio) });
	}
	return ratio >= 0.8 ? m.analytics_near_usual() : m.analytics_below_usual();
}
