import { describe, expect, it } from 'vitest';
import { fitToChannel, summarizeFit, writeOnceChannels, writeOnceSample } from './write-once';

const channel = (key: string) => writeOnceChannels.find((item) => item.key === key)!;

describe('fitToChannel', () => {
	it('splits the sample into an X thread whose parts each fit 280 and keep every word', () => {
		expect(writeOnceSample.length).toBeGreaterThan(300);
		expect(writeOnceSample.length).toBeLessThan(400);
		const fit = fitToChannel(writeOnceSample, channel('x'));
		expect(fit.over).toBe(true);
		expect(fit.parts.length).toBe(2);
		for (const part of fit.parts) expect(part.length).toBeLessThanOrEqual(280);
		expect(fit.parts.join(' ').split(/\s+/u)).toEqual(writeOnceSample.split(/\s+/u));
	});

	it('keeps the sample as one LinkedIn post under its limit', () => {
		const fit = fitToChannel(writeOnceSample, channel('linkedin'));
		expect(fit).toMatchObject({
			over: false,
			parts: [writeOnceSample],
			limit: 3000
		});
	});

	it('counts a link as 23 characters on X', () => {
		const fit = fitToChannel(`Read it at https://example.com/${'a'.repeat(200)}`, channel('x'));
		expect(fit.count).toBe('Read it at '.length + 23);
		expect(fit.parts).toHaveLength(1);
	});

	it('returns one empty part for empty text', () => {
		expect(fitToChannel('', channel('x')).parts).toEqual(['']);
	});
});

describe('summarizeFit', () => {
	const format = (value: number) => new Intl.NumberFormat('en-US').format(value);

	it('words a split post as a thread within the limit, not an overflow', () => {
		const summary = summarizeFit(fitToChannel(writeOnceSample, channel('bluesky')), format);
		expect(summary).toEqual({ count: '≤ 300 each', status: 'Thread of 2', tone: 'ok' });
	});

	it('keeps count against limit when the text fits in one post', () => {
		const summary = summarizeFit(fitToChannel('Hello', channel('linkedin')), format);
		expect(summary).toEqual({ count: '5 / 3,000', status: 'Fits', tone: 'ok' });
	});

	it('flags the overflow on a channel that cannot thread', () => {
		const summary = summarizeFit(fitToChannel('a'.repeat(3010), channel('linkedin')), format);
		expect(summary).toEqual({ count: '3,010 / 3,000', status: 'Over by 10', tone: 'over' });
	});
});
