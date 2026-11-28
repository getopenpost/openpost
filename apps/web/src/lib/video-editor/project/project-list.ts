/**
 * One list of Video Editor projects across storages. Local projects (a
 * projects folder on this device) and cloud projects (OpenPost) are mapped
 * to `ProjectListEntry` by their adapters on the start page and then
 * filtered and sorted together here.
 */

export type ProjectStorage = 'local' | 'cloud';

export interface ProjectListEntry {
	id: string;
	storage: ProjectStorage;
	name: string;
	/** Milliseconds since the epoch. */
	updatedAt: number;
	/** Canvas and length, when known. Cloud summaries learn them after the document loads. */
	width?: number;
	height?: number;
	fps?: number;
	/** Seconds. */
	duration?: number;
	thumbnailUrl?: string;
	/** Cloud project with a copy kept on this device. */
	offline?: boolean;
	syncStatus?: 'pending' | 'uploading' | 'saving' | 'synced' | 'needs_attention';
}

export type ProjectSort = 'updated' | 'name' | 'resolution';

export interface ProjectListFilter {
	query: string;
	/** `${width}×${height}` or 'all'. */
	resolution: string;
	/** Frame rate as a string or 'all'. */
	fps: string;
	storage: ProjectStorage | 'all';
	sort: ProjectSort;
}

export const DEFAULT_PROJECT_LIST_FILTER: ProjectListFilter = {
	query: '',
	resolution: 'all',
	fps: 'all',
	storage: 'all',
	sort: 'updated'
};

/** Search and filters only help once the list no longer fits at a glance. */
export const PROJECT_FILTER_THRESHOLD = 6;

export function projectEntryKey(entry: Pick<ProjectListEntry, 'id' | 'storage'>): string {
	return `${entry.storage}:${entry.id}`;
}

export function projectResolution(entry: ProjectListEntry): string | null {
	return entry.width && entry.height ? `${entry.width}×${entry.height}` : null;
}

export function filterProjectEntries(
	entries: readonly ProjectListEntry[],
	filter: ProjectListFilter,
	locale?: string
): ProjectListEntry[] {
	const query = filter.query.trim().toLocaleLowerCase(locale);
	const visible = entries.filter(
		(entry) =>
			(!query || entry.name.toLocaleLowerCase(locale).includes(query)) &&
			(filter.storage === 'all' || entry.storage === filter.storage) &&
			(filter.resolution === 'all' || projectResolution(entry) === filter.resolution) &&
			(filter.fps === 'all' || String(entry.fps) === filter.fps)
	);
	return visible.sort((left, right) => {
		if (filter.sort === 'name') return left.name.localeCompare(right.name, locale);
		if (filter.sort === 'resolution') {
			const difference =
				(right.width ?? 0) * (right.height ?? 0) - (left.width ?? 0) * (left.height ?? 0);
			if (difference !== 0) return difference;
		}
		return right.updatedAt - left.updatedAt;
	});
}

/** "28 Nov" in the reader's locale; the day and month a new video was started. */
export function formatShortDate(date: Date, locale?: string): string {
	return new Intl.DateTimeFormat(locale, {
		day: 'numeric',
		month: 'short'
	}).format(date);
}

const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
	['year', 365 * 24 * 60 * 60 * 1000],
	['month', 30 * 24 * 60 * 60 * 1000],
	['week', 7 * 24 * 60 * 60 * 1000],
	['day', 24 * 60 * 60 * 1000],
	['hour', 60 * 60 * 1000],
	['minute', 60 * 1000]
];

/** "2 days ago", "yesterday", "now" in the reader's locale. */
export function formatRelativeTime(then: number, now: number, locale?: string): string {
	const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
	const elapsed = then - now;
	for (const [unit, size] of RELATIVE_UNITS) {
		if (Math.abs(elapsed) >= size) return format.format(Math.round(elapsed / size), unit);
	}
	return format.format(0, 'minute');
}
