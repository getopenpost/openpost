import { describe, expect, it } from 'vitest';
import {
	buildGalleryRows,
	DEFAULT_GALLERY_METRICS,
	filterGallerySections,
	navigateGallery,
	visibleGalleryRows
} from './gallery-layout';

const item = (id: string, label = id) => ({ id, label });
const sections = [
	{ id: 'shapes', label: 'Shapes', items: ['a', 'b', 'c', 'd', 'e'].map((id) => item(id)) },
	{ id: 'timers', label: 'Timers', items: [item('t1', 'Countdown'), item('t2', 'Clock')] }
];

describe('filterGallerySections', () => {
	it('matches item labels and keeps a whole section when its name matches', () => {
		expect(
			filterGallerySections(sections, { query: 'count' }).map((s) => s.items.map((i) => i.id))
		).toEqual([['t1']]);
		expect(filterGallerySections(sections, { query: 'timers' })[0]?.items).toHaveLength(2);
	});

	it('limits results to the chosen section and the keep predicate', () => {
		const result = filterGallerySections(sections, {
			sectionId: 'shapes',
			keep: (candidate) => candidate.id === 'b'
		});
		expect(result.map((s) => [s.id, s.items.map((i) => i.id)])).toEqual([['shapes', ['b']]]);
	});
});

describe('buildGalleryRows', () => {
	it('packs items into rows by the narrowest card width and stacks sections', () => {
		// 240px inner width, 104px cards and 6px gaps fit two columns.
		const { rows, height } = buildGalleryRows(sections, { ...DEFAULT_GALLERY_METRICS, width: 256 });
		const itemRows = rows.filter((row) => row.kind === 'items');
		expect(itemRows.map((row) => row.items.map((i) => i.id))).toEqual([
			['a', 'b'],
			['c', 'd'],
			['e'],
			['t1', 't2']
		]);
		expect(rows.map((row) => row.kind)).toEqual([
			'header',
			'items',
			'items',
			'items',
			'header',
			'items'
		]);
		const last = rows.at(-1)!;
		expect(height).toBeGreaterThanOrEqual(last.top + last.height);
		for (let index = 1; index < rows.length; index += 1)
			expect(rows[index]!.top).toBeGreaterThanOrEqual(
				rows[index - 1]!.top + rows[index - 1]!.height
			);
	});
});

describe('visibleGalleryRows', () => {
	it('returns only the rows near the viewport of a long gallery', () => {
		const many = [
			{ id: 's', label: 'S', items: Array.from({ length: 600 }, (_, i) => item(`i${i}`)) }
		];
		const { rows } = buildGalleryRows(many, { ...DEFAULT_GALLERY_METRICS, width: 256 });
		const [start, end] = visibleGalleryRows(rows, 5000, 400, 100);
		expect(start).toBeGreaterThan(0);
		expect(end - start).toBeLessThan(20);
		for (const row of rows.slice(start, end)) {
			expect(row.top + row.height).toBeGreaterThanOrEqual(4900);
			expect(row.top).toBeLessThanOrEqual(5500);
		}
	});
});

describe('navigateGallery', () => {
	const { rows } = buildGalleryRows(sections, { ...DEFAULT_GALLERY_METRICS, width: 256 });

	it('moves in reading order and mirrors left and right for right-to-left layouts', () => {
		expect(navigateGallery(rows, 'a', 'ArrowRight')).toBe('b');
		expect(navigateGallery(rows, 'b', 'ArrowRight')).toBe('c');
		expect(navigateGallery(rows, 'b', 'ArrowRight', true)).toBe('a');
	});

	it('keeps the column on up and down, clamping to shorter rows and crossing sections', () => {
		expect(navigateGallery(rows, 'b', 'ArrowDown')).toBe('d');
		expect(navigateGallery(rows, 'd', 'ArrowDown')).toBe('e');
		expect(navigateGallery(rows, 'e', 'ArrowDown')).toBe('t1');
		expect(navigateGallery(rows, 'a', 'ArrowUp')).toBe('a');
	});

	it('jumps to the ends with Home and End', () => {
		expect(navigateGallery(rows, 'c', 'Home')).toBe('a');
		expect(navigateGallery(rows, 'c', 'End')).toBe('t2');
	});
});
