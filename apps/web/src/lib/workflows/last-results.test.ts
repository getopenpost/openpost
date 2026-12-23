import { describe, expect, it } from 'vitest';
import { lastSource, resultRuns } from './last-results';

const run = (id: string, mode: string, state: string, ...steps: string[]) => ({
	id,
	mode,
	state,
	steps: steps.map((step_id) => ({ step_id, state: 'succeeded' }))
});
const ids = (runs: { id: string }[]) => runs.map(({ id }) => id);

describe('runs whose results a workflow opens with', () => {
	it('takes the newest test of each step and the full run before them', () => {
		expect(
			ids(
				resultRuns([
					run('unfinished', 'live', 'running', 'a'),
					run('b-again', 'test', 'failed', 'b'),
					run('b-first', 'test', 'succeeded', 'b'),
					run('preview', 'preview', 'succeeded', 'a', 'b', 'c'),
					run('older', 'live', 'succeeded', 'a', 'b', 'c')
				])
			)
		).toEqual(['b-again', 'preview']);
	});

	it('stops after eight tests', () => {
		const tests = Array.from({ length: 12 }, (_, index) =>
			run(`${index}`, 'test', 'succeeded', `step-${index}`)
		);
		expect(ids(resultRuns(tests))).toEqual(['0', '1', '2', '3', '4', '5', '6', '7']);
	});
});

describe('test data a workflow opens with', () => {
	const started = (mode: string, kind: 'manual' | 'rss', source: Record<string, string>) => ({
		mode,
		definition: { schema: 1, source: { kind }, steps: [] },
		source
	});
	const post = {
		id: '7',
		title: 'Kiln news',
		body: 'Hot',
		url: 'https://a.example',
		published_at: ''
	};

	it('skips a run that an earlier trigger started', () => {
		expect(
			lastSource([started('live', 'manual', { text: 'old' }), started('live', 'rss', post)], 'rss')
		).toEqual(post);
	});

	it('keeps the data of a step test only when this trigger could have given it', () => {
		expect(lastSource([started('test', 'manual', post)], 'rss')).toEqual(post);
		expect(lastSource([started('test', 'manual', { title: 'Kiln news' })], 'rss')).toBeUndefined();
	});
});
