import { workspaceDateKeyFromISO } from '#lib/components/compose/schedule-timezone.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import { formatClockTime } from '#lib/relative-time.ts';

/** "in 6 hours", "in 2 days". Rounds down so it never promises more time than there is. */
export function timeUntil(at: string, now: number): string {
	const minutes = Math.max(1, Math.floor((Date.parse(at) - now) / 60_000));
	const relative = new Intl.RelativeTimeFormat(getLocaleTag());
	if (minutes < 60) return relative.format(minutes, 'minute');
	if (minutes < 48 * 60) return relative.format(Math.floor(minutes / 60), 'hour');
	return relative.format(Math.floor(minutes / (24 * 60)), 'day');
}

/** The clock time today, with its date on any other day. */
export function momentLabel(at: string, timeZone: string, now: number): string {
	if (
		workspaceDateKeyFromISO(at, timeZone) ===
		workspaceDateKeyFromISO(new Date(now).toISOString(), timeZone)
	) {
		return formatClockTime(at, timeZone);
	}
	return new Date(at).toLocaleString(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		hour: 'numeric',
		minute: '2-digit',
		timeZone
	});
}
