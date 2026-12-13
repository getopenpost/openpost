import { z } from 'zod';
import type { TrackedLink, TrackedLinkInput } from '@openpost/query-catalog';
import { parseDestination } from './utm.ts';

/** The API creates at most this many links in one atomic request. */
export const LINK_IMPORT_LIMIT = 100;

const COLUMNS = {
	destination: ['destination', 'url', 'long_url', 'long url', 'original url', 'target'],
	slug: ['slug', 'ending', 'alias', 'back_half', 'back-half', 'key'],
	domain: ['domain'],
	title: ['title', 'name'],
	campaign: ['campaign'],
	tags: ['tags', 'labels'],
	expires_at: ['expires_at', 'expires', 'expiry']
} as const;
type Column = keyof typeof COLUMNS;

export type LinkImportProblem = 'destination' | 'expiry' | 'duplicate';
export interface LinkImport {
	links: TrackedLinkInput[];
	/** Rows that cannot be imported, numbered as a spreadsheet shows them. */
	problems: { row: number; reason: LinkImportProblem }[];
	missingDestination: boolean;
}

/**
 * RFC 4180 records: quoted fields may hold separators, quotes and line breaks.
 * A quote left open at the end keeps its text: the quote becomes literal and parsing resumes after it.
 */
export function parseCSV(text: string): string[][] {
	const source = text.replace(/^\uFEFF/, '');
	const header = source.slice(0, source.search(/[\r\n]|$/));
	const separator = [',', ';', '\t'].toSorted(
		(left, right) => header.split(right).length - header.split(left).length
	)[0]!;
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	let openedAt = -1;
	for (let index = 0; index <= source.length; index += 1) {
		if (index === source.length) {
			if (!quoted) break;
			field = '"';
			quoted = false;
			index = openedAt;
			continue;
		}
		const character = source[index]!;
		if (quoted) {
			if (character !== '"') field += character;
			else if (source[index + 1] === '"') {
				field += '"';
				index += 1;
			} else quoted = false;
		} else if (character === '"' && field === '') {
			quoted = true;
			openedAt = index;
		} else if (character === separator) {
			row.push(field);
			field = '';
		} else if (character === '\n' || character === '\r') {
			if (character === '\r' && source[index + 1] === '\n') index += 1;
			rows.push([...row, field]);
			row = [];
			field = '';
		} else field += character;
	}
	if (field !== '' || row.length > 0) rows.push([...row, field]);
	return rows;
}

export function readLinkImport(text: string): LinkImport {
	const [header = [], ...rows] = parseCSV(text);
	const names = header.map((name) => name.trim().toLowerCase());
	const position = (column: Column) =>
		names.findIndex((name) => COLUMNS[column].some((alias) => alias === name));
	const result: LinkImport = {
		links: [],
		problems: [],
		missingDestination: position('destination') < 0
	};
	if (result.missingDestination) return result;
	const seen = new Set<string>();
	rows.forEach((cells, index) => {
		if (cells.every((cell) => !cell.trim())) return;
		const read = (column: Column) => undoFormulaGuard(cells[position(column)]?.trim() ?? '');
		const reject = (reason: LinkImportProblem) => result.problems.push({ row: index + 2, reason });
		const destination = parseDestination(read('destination'));
		if (!destination) return void reject('destination');
		const expires = read('expires_at');
		if (expires && !Number.isFinite(Date.parse(expires))) return void reject('expiry');
		const slug = read('slug');
		const domain = read('domain').toLowerCase();
		if (slug) {
			const identity = `${domain}/${slug}`;
			if (seen.has(identity)) return void reject('duplicate');
			seen.add(identity);
		}
		const title = read('title');
		const campaign = read('campaign');
		const tags = splitTags(read('tags'));
		const link: TrackedLinkInput = { destination: destination.href };
		if (slug) link.slug = slug;
		if (domain) link.domain = domain;
		if (title) link.title = title;
		if (campaign) link.campaign = campaign;
		if (tags.length) link.tags = tags;
		if (expires) link.expires_at = new Date(expires).toISOString();
		result.links.push(link);
	});
	return result;
}

const tagList = z.array(z.string());

// Keep ordinary spreadsheets readable. Only use a JSON array when a tag
// contains a delimiter or might itself be mistaken for an array.
function splitTags(cell: string): string[] {
	if (cell.startsWith('[')) {
		try {
			const tags = tagList.safeParse(JSON.parse(cell));
			if (tags.success) return tags.data;
		} catch {
			// A plain label may start with a bracket.
		}
	}
	return cell
		.split(/[,;|]/)
		.map((tag) => tag.trim())
		.filter(Boolean);
}

function joinTags(tags: string[]): string {
	return tags.some((tag) => /[,;|]/.test(tag) || tag.startsWith('['))
		? JSON.stringify(tags)
		: tags.join(', ');
}

/** Spreadsheets run cells that start with these characters as formulas; already-guarded text is guarded again. */
const FORMULA = /^'*[=+\-@\t\r]/;
const undoFormulaGuard = (value: string) => (/^'+[=+\-@\t\r]/.test(value) ? value.slice(1) : value);

function cell(value: string | number): string {
	const raw = String(value);
	const text = FORMULA.test(raw) ? `'${raw}` : raw;
	return /[",;\t\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function writeCSV(rows: (string | number)[][]): string {
	return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}\r\n`;
}

export function linksCSV(links: TrackedLink[]): string {
	return writeCSV([
		[
			'short_url',
			'destination',
			'domain',
			'slug',
			'title',
			'campaign',
			'tags',
			'status',
			'clicks_30d',
			'created_at',
			'expires_at',
			'origin'
		],
		...links.map((link) => [
			link.short_url,
			link.destination,
			link.domain,
			link.slug,
			link.title,
			link.campaign,
			joinTags(link.tags),
			link.status,
			link.clicks,
			link.created_at,
			link.expires_at ?? '',
			link.origin ?? ''
		])
	]);
}
