/**
 * Cut lists and chapters: read and write lists of source ranges as CSV
 * (seconds or timecodes), TSV, YouTube-style chapters or SRT, and turn
 * timeline markers into chapter text. Parsing adapted from Quick Cut's
 * segment interchange, itself modelled on LosslessCut's formats.
 */

import type { TimelineMarker } from '../project/types';

export const CUT_LIST_FORMATS = [
	'csv-seconds',
	'csv-timecode',
	'tsv-timecode',
	'chapters',
	'srt'
] as const;

export type CutListFormat = (typeof CUT_LIST_FORMATS)[number];

/** One kept range of a source, in source seconds. */
export interface CutRange {
	start: number;
	end: number;
	name?: string;
}

export type CutListErrorCode = 'empty' | 'invalid-row' | 'unclosed-quote' | 'outside' | 'too-short';

/** A cut list that cannot be read, with the 1-based row it failed on. */
export class CutListError extends Error {
	readonly code: CutListErrorCode;
	readonly row?: number;

	constructor(code: CutListErrorCode, row?: number) {
		super(row === undefined ? `Cut list ${code}` : `Cut list ${code} at row ${row}`);
		this.name = 'CutListError';
		this.code = code;
		this.row = row;
	}
}

/** Shorter ranges are rejected: they cannot hold a frame at common frame rates. */
export const MIN_CUT_SECONDS = 0.05;

interface ParsedRange {
	start: number;
	end?: number;
	name?: string;
}

const TIMESTAMP_PATTERN = String.raw`(?:\d+:)?\d{1,2}:\d{1,2}(?:[.,]\d+)?`;

function parseTimestamp(value: string): number | null {
	const trimmed = value.trim().replace(',', '.');
	if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
		const seconds = Number(trimmed);
		return Number.isFinite(seconds) ? seconds : null;
	}
	const parts = trimmed.split(':');
	if (parts.length < 2 || parts.length > 3 || parts.some((part) => part === '')) return null;
	const values = parts.map(Number);
	if (values.some((part) => !Number.isFinite(part) || part < 0)) return null;
	const seconds = values.at(-1)!;
	const minutes = values.at(-2)!;
	const hours = values.length === 3 ? values[0]! : 0;
	if (seconds >= 60 || minutes >= 60) return null;
	return hours * 3600 + minutes * 60 + seconds;
}

function formatTimestamp(seconds: number, fractionDigits = 3): string {
	const safe = Math.max(0, seconds);
	const scale = 10 ** fractionDigits;
	// Whole-second stamps (chapters) floor, so a chapter never starts late.
	const fraction = fractionDigits > 0 ? Math.round((safe - Math.floor(safe)) * scale) : 0;
	const rollover = fraction === scale;
	const whole = Math.floor(rollover ? safe + 1 : safe);
	const base = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60]
		.map((part) => String(part).padStart(2, '0'))
		.join(':');
	return fractionDigits > 0
		? `${base}.${String(rollover ? 0 : fraction).padStart(fractionDigits, '0')}`
		: base;
}

function parseDelimited(text: string, delimiter: ',' | '\t'): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	const input = text.replace(/^﻿/u, '');
	for (let index = 0; index < input.length; index += 1) {
		const character = input[index]!;
		if (quoted) {
			if (character === '"' && input[index + 1] === '"') {
				field += '"';
				index += 1;
			} else if (character === '"') quoted = false;
			else field += character;
			continue;
		}
		if (character === '"' && field === '') quoted = true;
		else if (character === delimiter) {
			row.push(field);
			field = '';
		} else if (character === '\n' || character === '\r') {
			row.push(field);
			field = '';
			if (row.some((value) => value.trim() !== '')) rows.push(row);
			row = [];
			if (character === '\r' && input[index + 1] === '\n') index += 1;
		} else field += character;
	}
	if (quoted) throw new CutListError('unclosed-quote');
	row.push(field);
	if (row.some((value) => value.trim() !== '')) rows.push(row);
	return rows;
}

function parseDelimitedRanges(text: string, delimiter: ',' | '\t'): ParsedRange[] {
	const rows = parseDelimited(text, delimiter);
	const header = rows[0]?.[0]?.trim().toLowerCase() === 'start';
	return (header ? rows.slice(1) : rows).map((row, index) => {
		const start = parseTimestamp(row[0] ?? '');
		const endText = row[1]?.trim() ?? '';
		const end = endText === '' ? undefined : parseTimestamp(endText);
		if (start === null || end === null) throw new CutListError('invalid-row', index + 1);
		return { start, end, name: row[2]?.trim() || undefined };
	});
}

function parseChapters(text: string): ParsedRange[] {
	const linePattern = new RegExp(`^\\s*(${TIMESTAMP_PATTERN})(?:\\s*[-–—]?)?\\s+(.+?)\\s*$`, 'u');
	const markers = text
		.split(/\r?\n/u)
		.flatMap((line) => {
			const match = line.match(linePattern);
			const start = match ? parseTimestamp(match[1]!) : null;
			return match && start !== null ? [{ start, name: match[2]!.trim() }] : [];
		})
		.toSorted((left, right) => left.start - right.start);
	return markers.map((marker, index) => ({
		...marker,
		end: markers[index + 1]?.start
	}));
}

function parseSrt(text: string): ParsedRange[] {
	const timing = new RegExp(
		`^\\s*(${TIMESTAMP_PATTERN})\\s*-->\\s*(${TIMESTAMP_PATTERN})(?:\\s+.*)?$`,
		'u'
	);
	const lines = text.replace(/^﻿/u, '').split(/\r?\n/u);
	const ranges: ParsedRange[] = [];
	for (let index = 0; index < lines.length; index += 1) {
		const match = lines[index]!.match(timing);
		if (!match) continue;
		const start = parseTimestamp(match[1]!);
		const end = parseTimestamp(match[2]!);
		if (start === null || end === null) continue;
		const nameLines: string[] = [];
		for (index += 1; index < lines.length && lines[index]!.trim() !== ''; index += 1) {
			nameLines.push(lines[index]!.trim());
		}
		ranges.push({ start, end, name: nameLines.join(' ').trim() || undefined });
	}
	return ranges;
}

/**
 * Parse a cut list against a source of `duration` seconds. A missing end runs
 * to the next row's start, or to the end of the source.
 */
export function parseCutList(text: string, format: CutListFormat, duration: number): CutRange[] {
	const ranges =
		format === 'chapters'
			? parseChapters(text)
			: format === 'srt'
				? parseSrt(text)
				: parseDelimitedRanges(text, format === 'tsv-timecode' ? '\t' : ',');
	if (ranges.length === 0) throw new CutListError('empty');
	return ranges.map((range, index) => {
		const end = range.end ?? ranges[index + 1]?.start ?? duration;
		if (range.start < 0 || range.start > duration || end > duration + 0.001) {
			throw new CutListError('outside', index + 1);
		}
		if (end - range.start < MIN_CUT_SECONDS) throw new CutListError('too-short', index + 1);
		return {
			start: range.start,
			end: Math.min(end, duration),
			name: range.name
		};
	});
}

function quoteField(value: string, delimiter: ',' | '\t'): string {
	if (!value.includes(delimiter) && !/["\r\n]/u.test(value)) return value;
	return `"${value.replaceAll('"', '""')}"`;
}

function formatDelimited(
	ranges: readonly CutRange[],
	delimiter: ',' | '\t',
	formatTime: (seconds: number) => string
): string {
	const rows = [
		['Start', 'End', 'Name'],
		...ranges.map((range) => [formatTime(range.start), formatTime(range.end), range.name ?? ''])
	];
	return `${rows.map((row) => row.map((value) => quoteField(value, delimiter)).join(delimiter)).join('\r\n')}\r\n`;
}

function chapterTimestamp(seconds: number): string {
	const full = formatTimestamp(seconds, 0);
	return full.startsWith('00:') ? full.slice(3) : full;
}

/** Write ranges in `format`. Unnamed rows get "Clip 1", "Clip 2"... from `fallbackName`. */
export function formatCutList(
	ranges: readonly CutRange[],
	format: CutListFormat,
	fallbackName: (index: number) => string = (index) => `Clip ${index + 1}`
): string {
	switch (format) {
		case 'csv-seconds':
			return formatDelimited(ranges, ',', (seconds) => String(Number(seconds.toFixed(6))));
		case 'csv-timecode':
			return formatDelimited(ranges, ',', (seconds) => formatTimestamp(seconds));
		case 'tsv-timecode':
			return formatDelimited(ranges, '\t', (seconds) => formatTimestamp(seconds));
		case 'chapters':
			return ranges
				.map(
					(range, index) => `${chapterTimestamp(range.start)} ${range.name || fallbackName(index)}`
				)
				.join('\n');
		case 'srt':
			return ranges
				.map(
					(range, index) =>
						`${index + 1}\r\n${formatTimestamp(range.start).replace('.', ',')} --> ${formatTimestamp(range.end).replace('.', ',')}\r\n${range.name || fallbackName(index)}\r\n`
				)
				.join('\r\n');
	}
}

export function cutListFormatForFile(fileName: string): CutListFormat {
	const lower = fileName.toLowerCase();
	if (lower.endsWith('.tsv')) return 'tsv-timecode';
	if (lower.endsWith('.srt')) return 'srt';
	if (lower.endsWith('.txt')) return 'chapters';
	return 'csv-timecode';
}

export function cutListFileExtension(format: CutListFormat): string {
	switch (format) {
		case 'tsv-timecode':
			return 'tsv';
		case 'srt':
			return 'srt';
		case 'chapters':
			return 'txt';
		default:
			return 'csv';
	}
}

/**
 * Chapter text from named markers. Times are relative to the rendered range,
 * in whole seconds, and the chapter already in progress at the range start
 * becomes 0:00.
 */
export function chaptersFromMarkers(
	markers: readonly TimelineMarker[],
	fps: number,
	range: { startFrame: number; endFrame: number }
): string {
	if (!Number.isFinite(fps) || fps <= 0 || range.endFrame <= range.startFrame) return '';
	const named = markers
		.filter((marker) => !marker.kind && marker.label?.trim() && Number.isFinite(marker.frame))
		.toSorted((a, b) => a.frame - b.frame);
	const entries = new Map<number, string>();
	const preceding = named.findLast((marker) => marker.frame <= range.startFrame);
	if (preceding) entries.set(0, preceding.label!.trim().replace(/\s+/gu, ' '));
	for (const marker of named) {
		if (marker.frame < range.startFrame || marker.frame >= range.endFrame) continue;
		const seconds = Math.floor((marker.frame - range.startFrame) / fps);
		if (!entries.has(seconds)) entries.set(seconds, marker.label!.trim().replace(/\s+/gu, ' '));
	}
	return formatCutList(
		[...entries].map(([start, name]) => ({ start, end: start, name })),
		'chapters'
	);
}
