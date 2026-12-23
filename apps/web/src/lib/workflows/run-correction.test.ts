import { describe, expect, it } from 'vitest';
import type { Run } from './api';
import { correctableText, jsonProblem } from './run-correction';

const body = '{"name":"Cream bowls","count":';
const run = {
	state: 'failed',
	error: 'text is not valid JSON',
	source: { body },
	definition: {
		schema: 1,
		source: { kind: 'manual' },
		steps: [{ id: 'read', kind: 'parse_json', inputs: { text: { reference: 'source.body' } } }]
	},
	steps: [{ step_id: 'read', kind: 'parse_json', state: 'failed', inputs: { text: body } }]
} as unknown as Run;

describe('correcting the text a run started with', () => {
	it('offers the text only when the failed step read exactly it', () => {
		expect(correctableText(run)).toBe(body);
		expect(correctableText({ ...run, source: { body: 'something else' } })).toBeUndefined();
		expect(correctableText({ ...run, error: 'the request timed out' })).toBeUndefined();
	});

	it('says where cut-off text stops, and only then', () => {
		expect(jsonProblem(body)).toContain('cut off after “count”');
		expect(jsonProblem('{"name":"Cream bo')).toContain('cut off after “Cream bo”');
		expect(jsonProblem('{"name": Cream}')).toBe(
			'The text is not valid JSON. Correct it, then run again.'
		);
		expect(jsonProblem('{"name":"a}","count":3}')).toBe('');
	});
});
