import { describe, expect, it } from 'vitest';
import { referenceLabel, referenceParts } from './reference-path';

describe('referenceLabel', () => {
	it('keeps the brackets of a field whose name is not a plain word', () => {
		const step = [{ value: 'source', label: 'Trigger', dynamic: true }];
		expect(referenceLabel('source["a.b"]', step)).toBe('Trigger: ["a.b"]');
		expect(referenceLabel('source["a.b"].c', step)).toBe('Trigger: ["a.b"].c');
	});

	it('continues the label of a bracketed field', () => {
		const field = [{ value: 'source["a b"]', label: 'Trigger: a b', dynamic: true }];
		expect(referenceLabel('source["a b"].c', field)).toBe('Trigger: a b.c');
	});
});

it('accepts older raw property names only below a step ID the server allows', () => {
	expect(referenceParts(`${'a'.repeat(64)}.my field`)).toEqual(['a'.repeat(64), 'my field']);
	expect(referenceParts(`${'a'.repeat(65)}.my field`)).toBeUndefined();
});
