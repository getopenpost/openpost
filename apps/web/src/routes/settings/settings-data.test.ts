import { describe, expect, it } from 'vitest';
import { usernameProblem } from './settings-data';

describe('usernameProblem', () => {
	it('accepts what the server accepts after normalizing case and a leading @', () => {
		expect(usernameProblem('@Rodrigo_Dias-2')).toBeNull();
		expect(usernameProblem('abc')).toBeNull();
	});

	it('names the rule a rejected username breaks', () => {
		expect(usernameProblem('ab')).toBe('length');
		expect(usernameProblem('a'.repeat(31))).toBe('length');
		expect(usernameProblem('bad name!!')).toBe('pattern');
		expect(usernameProblem('-edge')).toBe('pattern');
		expect(usernameProblem('Settings')).toBe('reserved');
	});
});
