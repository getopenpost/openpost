/**
 * Pure layout for the shared asset Gallery: search filtering, the row model
 * that lets long galleries render only what is on screen, and grid keyboard
 * navigation across sections with different column counts.
 */

export interface GalleryLayoutItem {
	id: string;
	label: string;
	keywords?: string;
}

export interface GalleryLayoutSection<T extends GalleryLayoutItem> {
	id: string;
	label: string;
	items: readonly T[];
	/** Thumbnail width divided by height. Defaults to 16:9. */
	aspect?: number;
	/** Narrowest card before the grid drops a column. */
	minCardWidth?: number;
	/** Renders a full-width action row after the items, such as "Show all". */
	footer?: boolean;
	/** Hides the section heading, for galleries with one unnamed section. */
	hideHeading?: boolean;
	/** Keeps the heading and footer while the section has no items (loading or failed). */
	keepEmpty?: boolean;
}

export interface GalleryMetrics {
	width: number;
	gap: number;
	padding: number;
	headerHeight: number;
	labelHeight: number;
	footerHeight: number;
}

export type GalleryRow<T extends GalleryLayoutItem> =
	| { kind: 'header'; key: string; sectionId: string; label: string; top: number; height: number }
	| {
			kind: 'items';
			key: string;
			sectionId: string;
			items: readonly T[];
			columns: number;
			cardWidth: number;
			thumbHeight: number;
			top: number;
			height: number;
	  }
	| { kind: 'footer'; key: string; sectionId: string; top: number; height: number };

export interface GalleryLayout<T extends GalleryLayoutItem> {
	rows: GalleryRow<T>[];
	height: number;
}

export const DEFAULT_GALLERY_METRICS: GalleryMetrics = {
	width: 0,
	gap: 6,
	padding: 8,
	headerHeight: 26,
	labelHeight: 20,
	footerHeight: 34
};

/** Above this many visible items the gallery renders only the rows on screen. */
export const GALLERY_VIRTUALIZE_THRESHOLD = 200;

export function normalizeGalleryQuery(query: string): string {
	return query.trim().toLocaleLowerCase();
}

export function filterGallerySections<
	T extends GalleryLayoutItem,
	S extends GalleryLayoutSection<T>
>(
	sections: readonly S[],
	options: { query?: string; sectionId?: string | null; keep?: (item: T) => boolean } = {}
): S[] {
	const query = normalizeGalleryQuery(options.query ?? '');
	const result: S[] = [];
	for (const section of sections) {
		if (options.sectionId && section.id !== options.sectionId) continue;
		const sectionMatches = query !== '' && section.label.toLocaleLowerCase().includes(query);
		const items = section.items.filter(
			(item) =>
				(options.keep ? options.keep(item) : true) &&
				(query === '' ||
					sectionMatches ||
					`${item.label} ${item.keywords ?? ''}`.toLocaleLowerCase().includes(query))
		);
		if (items.length > 0 || (section.keepEmpty && query === '' && !options.keep))
			result.push({ ...section, items });
	}
	return result;
}

export function countGalleryItems(sections: readonly GalleryLayoutSection<GalleryLayoutItem>[]) {
	let count = 0;
	for (const section of sections) count += section.items.length;
	return count;
}

export function galleryColumns(width: number, minCardWidth: number, gap: number): number {
	if (width <= 0) return 2;
	return Math.max(2, Math.floor((width + gap) / (minCardWidth + gap)));
}

export function buildGalleryRows<T extends GalleryLayoutItem>(
	sections: readonly GalleryLayoutSection<T>[],
	metrics: GalleryMetrics
): GalleryLayout<T> {
	const rows: GalleryRow<T>[] = [];
	const inner = Math.max(0, metrics.width - metrics.padding * 2);
	let top = metrics.padding;
	for (const section of sections) {
		if (!section.hideHeading) {
			rows.push({
				kind: 'header',
				key: `h:${section.id}`,
				sectionId: section.id,
				label: section.label,
				top,
				height: metrics.headerHeight
			});
			top += metrics.headerHeight;
		}
		const columns = galleryColumns(inner, section.minCardWidth ?? 104, metrics.gap);
		const cardWidth = Math.max(0, (inner - metrics.gap * (columns - 1)) / columns);
		const thumbHeight = Math.round(cardWidth / (section.aspect ?? 16 / 9));
		const height = thumbHeight + metrics.labelHeight + metrics.gap;
		for (let start = 0; start < section.items.length; start += columns) {
			rows.push({
				kind: 'items',
				key: `i:${section.id}:${start}`,
				sectionId: section.id,
				items: section.items.slice(start, start + columns),
				columns,
				cardWidth,
				thumbHeight,
				top,
				height
			});
			top += height;
		}
		if (section.footer) {
			rows.push({
				kind: 'footer',
				key: `f:${section.id}`,
				sectionId: section.id,
				top,
				height: metrics.footerHeight
			});
			top += metrics.footerHeight;
		}
		top += metrics.gap;
	}
	return { rows, height: top + metrics.padding };
}

/** Index range [start, end) of rows that intersect the viewport plus overscan. */
export function visibleGalleryRows(
	rows: readonly GalleryRow<GalleryLayoutItem>[],
	scrollTop: number,
	viewportHeight: number,
	overscan = 240
): [number, number] {
	const min = scrollTop - overscan;
	const max = scrollTop + viewportHeight + overscan;
	let low = 0;
	let high = rows.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		const row = rows[middle]!;
		if (row.top + row.height < min) low = middle + 1;
		else high = middle;
	}
	let end = low;
	while (end < rows.length && rows[end]!.top <= max) end += 1;
	return [low, end];
}

export type GalleryNavigationKey =
	| 'ArrowLeft'
	| 'ArrowRight'
	| 'ArrowUp'
	| 'ArrowDown'
	| 'Home'
	| 'End';

/**
 * The item id that keyboard focus moves to. Left and Right follow reading
 * order (mirrored in right-to-left layouts); Up and Down keep the column,
 * clamped to shorter rows, and cross section boundaries.
 */
export function navigateGallery<T extends GalleryLayoutItem>(
	rows: readonly GalleryRow<T>[],
	currentId: string | null,
	key: GalleryNavigationKey,
	rtl = false
): string | null {
	const itemRows = rows.filter(
		(row): row is Extract<GalleryRow<T>, { kind: 'items' }> => row.kind === 'items'
	);
	const flat = itemRows.flatMap((row) => row.items.map((item) => item.id));
	if (flat.length === 0) return null;
	if (key === 'Home') return flat[0]!;
	if (key === 'End') return flat.at(-1)!;
	const current = currentId === null ? -1 : flat.indexOf(currentId);
	if (current < 0) return flat[0]!;
	const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
	if (horizontal) {
		const forward = (key === 'ArrowRight') !== rtl;
		return flat[Math.min(flat.length - 1, Math.max(0, current + (forward ? 1 : -1)))]!;
	}
	const rowIndex = itemRows.findIndex((row) => row.items.some((item) => item.id === currentId));
	const row = itemRows[rowIndex]!;
	const column = row.items.findIndex((item) => item.id === currentId);
	const target = itemRows[rowIndex + (key === 'ArrowDown' ? 1 : -1)];
	if (!target) return currentId;
	return target.items[Math.min(column, target.items.length - 1)]!.id;
}
