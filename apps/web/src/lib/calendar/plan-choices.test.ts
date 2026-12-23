import { describe, expect, it } from 'vitest';
import { newChoices, parsePace, parsePlan, problemGroups } from './plan-choices.ts';

describe('plan choices', () => {
	it('keeps the pace someone already chose and ignores anything else', () => {
		expect(parsePace('{"days":[6,1,1,9],"goal":4}')).toEqual({ days: [1, 6], goal: 4 });
		const usual = { days: [0, 1, 2, 3, 4, 5, 6], goal: 5 };
		expect(parsePace('{"days":[],"goal":0}')).toEqual(usual);
		expect(parsePace('nope')).toEqual(usual);
	});

	it('restores a saved plan and drops what it cannot read', () => {
		const saved = {
			perWeek: 7,
			seed: 2,
			days: [1, 2],
			skipped: ['2026-01-07', 4],
			kept: { a: '2026-01-06T09:00:00.000Z', b: null },
			out: ['c'],
			first: ['a'],
			only: 'x'
		};
		const start = '2026-01-05';
		expect(parsePlan(JSON.stringify({ start, choices: saved }))).toEqual({
			start,
			choices: {
				...saved,
				skipped: ['2026-01-07'],
				kept: { a: '2026-01-06T09:00:00.000Z' },
				only: [],
				held: {}
			}
		});
		expect(parsePlan(JSON.stringify({ start: 'soon', choices: saved }))).toBeNull();
		expect(parsePlan(null)).toBeNull();
		expect(newChoices()).toEqual({
			perWeek: 5,
			seed: 0,
			days: [0, 1, 2, 3, 4, 5, 6],
			skipped: [],
			kept: {},
			held: {},
			out: [],
			first: [],
			only: []
		});
	});

	it('gathers posts that need the same thing', () => {
		const posts = [
			{ id: '1', problem: 'Bluesky: Too long.' },
			{ id: '2', problem: '' },
			{ id: '3', problem: 'Instagram: Add an image.' },
			{ id: '4', problem: 'Instagram: Add an image.' }
		];
		expect(problemGroups(posts).map(({ problem, posts }) => [problem, posts.length])).toEqual([
			['Instagram: Add an image.', 2],
			['Bluesky: Too long.', 1]
		]);
	});
});
