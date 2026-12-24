import { describe, expect, it } from 'vitest';
import { changedParts } from './changed-parts';

describe('changedParts', () => {
	it('uses the words people see for what the server says changed', () => {
		expect(changedParts(['content', 'destination overrides', 'repost automation'])).toBe(
			'text, account versions, and reposts'
		);
	});

	it('still says something for a part this version does not know', () => {
		expect(changedParts([])).toBe('draft');
		expect(changedParts(['a_new_part', 'another_part'])).toBe('draft');
	});
});
