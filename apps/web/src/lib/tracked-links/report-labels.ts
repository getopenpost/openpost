import { m } from '#lib/paraglide/messages.js';
import { getLocaleTag } from '#lib/i18n.ts';
import type { TrackedLink, TrackedLinkReport } from '#lib/query/tracked-links.ts';
import { shortLabel } from './format.ts';
import { destinationLabel } from './utm.ts';

export const BREAKDOWN_DIMENSIONS = [
	'link',
	'referrer',
	'campaign',
	'country',
	'device',
	'browser',
	'os',
	'target',
	'hour'
] as const;
export const REPORT_DAYS = [7, 30, 90, 365] as const;
export type ReportDays = (typeof REPORT_DAYS)[number];

/** Clicks own the theme's fourth chart colour, as views, engagement and followers own the first three. */
export const CLICKS_COLOR = 'var(--chart-4)';

export type BreakdownDimension = (typeof BREAKDOWN_DIMENSIONS)[number];

export function dimensionLabel(dimension: BreakdownDimension): string {
	switch (dimension) {
		case 'link':
			return m.compose_ai_context_links();
		case 'referrer':
			return m.links_by_referrer();
		case 'campaign':
			return m.workflows_utm_campaign();
		case 'country':
			return m.links_by_country();
		case 'device':
			return m.links_by_device();
		case 'browser':
			return m.links_by_browser();
		case 'os':
			return m.links_by_os();
		case 'target':
			return m.common_destinations();
		case 'hour':
			return m.links_by_hour();
	}
}

function hourLabel(label: string): string {
	const date = new Date(Date.UTC(2000, 0, 1, Number(label)));
	if (!Number.isFinite(date.getTime())) return label;
	return new Intl.DateTimeFormat(getLocaleTag(), {
		hour: 'numeric',
		minute: '2-digit',
		timeZone: 'UTC'
	}).format(date);
}

export function breakdownLabel(
	dimension: BreakdownDimension,
	label: string,
	link?: TrackedLink
): string {
	if (!label || label.toLowerCase() === 'unknown') return m.links_unknown();
	if (label.toLowerCase() === 'other') return m.video_editor_media_filter_other();
	if (dimension === 'hour') return hourLabel(label);
	if (dimension === 'target') return destinationLabel(label);
	if (dimension === 'link') {
		return link ? shortLabel(link) : label.replace(/^https?:\/\//, '');
	}
	if (dimension === 'country' && /^[A-Za-z]{2}$/.test(label))
		return (
			new Intl.DisplayNames([getLocaleTag()], { type: 'region', fallback: 'code' }).of(
				label.toUpperCase()
			) ?? label
		);
	if (dimension === 'device') return deviceLabel(label);
	return label;
}

function deviceLabel(label: string) {
	switch (label.toLowerCase()) {
		case 'desktop':
			return m.theme_editor_desktop();
		case 'mobile':
			return m.links_device_phone();
		case 'tablet':
			return m.links_device_tablet();
		default:
			return label;
	}
}

/** A ranking with one entry that holds every click says nothing the total does not. */
export function isInformative(report: TrackedLinkReport, dimension: BreakdownDimension): boolean {
	const rows = report.breakdowns.filter((item) => item.dimension === dimension);
	if (dimension !== 'link' && dimension !== 'campaign' && dimension !== 'target')
		return rows.length > 0;
	return rows.length > 1 || (rows.length === 1 && rows[0]!.clicks < report.clicks);
}

export function breakdownRows(report: TrackedLinkReport, dimension: BreakdownDimension) {
	const rows = report.breakdowns.filter((item) => item.dimension === dimension);
	return dimension === 'hour'
		? rows.toSorted((left, right) => left.label.localeCompare(right.label))
		: rows.toSorted((left, right) => right.clicks - left.clicks);
}
