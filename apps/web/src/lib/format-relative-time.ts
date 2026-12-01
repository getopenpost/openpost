import { getLocaleTag } from '#lib/i18n.ts';

/** Relative time up to a week ("2 hours ago"), then a short calendar date. */
export function formatRelativeTime(value: string | number | Date, now = Date.now()): string {
	const timestamp = new Date(value);
	if (Number.isNaN(timestamp.getTime())) return '';
	const elapsedSeconds = Math.max(0, Math.round((now - timestamp.getTime()) / 1000));
	const relative = new Intl.RelativeTimeFormat(getLocaleTag(), { numeric: 'auto' });
	if (elapsedSeconds < 60) return relative.format(0, 'minute');
	if (elapsedSeconds < 3600) return relative.format(-Math.round(elapsedSeconds / 60), 'minute');
	if (elapsedSeconds < 86400) return relative.format(-Math.round(elapsedSeconds / 3600), 'hour');
	if (elapsedSeconds < 604800) return relative.format(-Math.round(elapsedSeconds / 86400), 'day');
	return timestamp.toLocaleDateString(getLocaleTag(), {
		month: 'short',
		day: 'numeric',
		year: timestamp.getFullYear() === new Date(now).getFullYear() ? undefined : 'numeric'
	});
}
