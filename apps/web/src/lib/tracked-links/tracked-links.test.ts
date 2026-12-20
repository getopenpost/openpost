import { describe, expect, it } from 'vitest';
import { clientMark } from './client-marks';
import { linksCSV, readLinkImport } from './csv';
import { applyUTM, destinationLabel, parseDestination, readUTM } from './utm';

const noUTM = { source: '', medium: '', campaign: '', term: '', content: '' };

describe('link destinations', () => {
	it('accepts public web addresses and rejects everything else', () => {
		expect(parseDestination('studio.example/a')?.href).toBe('https://studio.example/a');
		for (const value of [
			'',
			'javascript:alert(1)',
			'https://me:secret@studio.example',
			'http://localhost',
			'two words.example'
		]) {
			expect(parseDestination(value), value).toBeUndefined();
		}
	});

	it('replaces only UTM values and keeps a signed query byte for byte', () => {
		const signed = 'https://studio.example/f?sig=a%2Fb+c&utm_source=old&z=%7E#part';
		expect(applyUTM(signed, { ...noUTM, source: 'news letter', medium: 'email' })).toBe(
			'https://studio.example/f?sig=a%2Fb+c&z=%7E&utm_source=news%20letter&utm_medium=email#part'
		);
		expect(applyUTM(signed, { ...noUTM, source: 'old' })).toBe(signed);
		expect(readUTM(signed).source).toBe('old');
	});

	it('keeps query values out of labels', () => {
		expect(destinationLabel('https://www.studio.example/f?token=secret')).toBe('studio.example/f');
	});
});

describe('link CSV', () => {
	it('imports quoted fields and reports unusable rows by spreadsheet number', () => {
		const result = readLinkImport(
			'\uFEFFURL,Slug,Title,Tags,Expires\r\n' +
				'https://studio.example/a,one,"Hello, ""you""\nthere","x, y",2027-01-02T03:04:05Z\r\n' +
				'ftp://studio.example,two,,,\r\n' +
				'https://studio.example/b,one,,,\r\n' +
				'https://studio.example/c,three,,,soon\r\n'
		);
		expect(result.links).toEqual([
			{
				destination: 'https://studio.example/a',
				slug: 'one',
				title: 'Hello, "you"\nthere',
				tags: ['x', 'y'],
				expires_at: '2027-01-02T03:04:05.000Z'
			}
		]);
		expect(result.problems).toEqual([
			{ row: 3, reason: 'destination' },
			{ row: 4, reason: 'duplicate' },
			{ row: 5, reason: 'expiry' }
		]);
	});

	it('round-trips tag separators, leading apostrophes and an unterminated quote', () => {
		const link = {
			id: '1',
			domain: 'go.studio.example',
			slug: 'one',
			destination: 'https://studio.example/a',
			short_url: 'https://go.studio.example/one',
			title: "'=kept",
			campaign: '',
			status: 'active' as const,
			created_at: '2026-12-01T00:00:00Z',
			tags: [],
			revision: 1,
			clicks: 0,
			locked: false
		};
		for (const tags of [
			['a;b'],
			['x|y'],
			['a,b', 'c'],
			['a', 'b c'],
			['a,b', 'c;d', 'e|f'],
			['["hello"]']
		]) {
			expect(readLinkImport(linksCSV([{ ...link, tags }])).links[0]).toMatchObject({
				title: "'=kept",
				tags
			});
		}
		expect(
			readLinkImport('url,title\nhttps://studio.example/a,"oops\nhttps://studio.example/b,ok\n')
				.links
		).toEqual([
			{ destination: 'https://studio.example/a', title: '"oops' },
			{ destination: 'https://studio.example/b', title: 'ok' }
		]);
	});

	it('requires a destination column', () => {
		expect(readLinkImport('slug\none').missingDestination).toBe(true);
	});

	it('neutralizes spreadsheet formulas on export and restores them on import', () => {
		const csv = linksCSV([
			{
				id: '1',
				domain: 'go.studio.example',
				slug: 'one',
				destination: 'https://studio.example/a',
				short_url: 'https://go.studio.example/one',
				title: '=HYPERLINK("x")',
				campaign: '',
				status: 'active',
				created_at: '2026-12-01T00:00:00Z',
				tags: ['a', 'b'],
				revision: 1,
				clicks: 4,
				locked: false
			}
		]);
		expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
		expect(readLinkImport(csv).links[0]).toMatchObject({
			title: '=HYPERLINK("x")',
			tags: ['a', 'b']
		});
	});
});

describe('breakdown marks', () => {
	it('marks recorded client labels and leaves unknown ones blank', () => {
		const windows = clientMark('os', 'Windows');
		expect(windows).toContain('<path');
		expect(clientMark('os', 'Windows Phone')).toBe(windows);
		expect(clientMark('os', 'iOS')).toBe(clientMark('os', 'macOS'));
		expect(clientMark('browser', 'Opera Mini')).toBe(clientMark('browser', 'Opera'));
		expect(clientMark('device', 'Mobile')).toBeDefined();
		expect(clientMark('referrer', 'google.co.uk')).toBe(clientMark('referrer', 'google.com'));
		expect(clientMark('referrer', 't.co')).toBe(clientMark('referrer', 'x.com'));
		for (const [dimension, label] of [
			['browser', 'Unknown'],
			['browser', 'Samsung Internet'],
			['os', 'Unknown'],
			['referrer', 'Direct / unknown'],
			['referrer', 'notgoogle.com'],
			['campaign', 'Chrome']
		] as const) {
			expect(clientMark(dimension, label), label).toBeUndefined();
		}
	});
});
