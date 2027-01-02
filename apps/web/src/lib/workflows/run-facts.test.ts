import { describe, expect, it } from 'vitest';
import type { Step } from './api';
import { runResult } from './run-facts';

const finished = (...steps: [kind: Step['kind'], state: string][]) => ({
	definition: {
		schema: 1,
		source: { kind: 'rendition_published' as const },
		steps: steps.map(([kind]) => ({ id: kind, kind, name: '', inputs: {} }))
	},
	steps: steps.map(([kind, state]) => ({ step_id: kind, state }))
});

describe('what a finished run left behind', () => {
	it('says a reply went out once its step is done', () => {
		expect(runResult(finished(['wait', 'succeeded'], ['reply', 'succeeded']))).toBe('Reply sent');
	});

	it('says when the reply had nowhere to go', () => {
		expect(runResult(finished(['wait', 'succeeded'], ['reply', 'skipped']))).toBe('Skipped');
	});

	it('names what was made before a skipped step', () => {
		expect(runResult(finished(['create_draft', 'succeeded'], ['reply', 'skipped']))).toBe(
			'Draft created'
		);
	});
});
