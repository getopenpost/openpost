import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	appendReferencePath,
	referenceLabel,
	referenceParts,
	referenceTokens,
	wholeReferenceToken
} from './reference-path';

// The same cases on every run. OPENPOST_PBT_SEED=<n> explores others.
const settings = {
	seed: Number(process.env.OPENPOST_PBT_SEED) || 0x5eed1234,
	numRuns: 150
};

const forbidden = ['__proto__', 'constructor', 'prototype'];
const stepID = fc
	.stringMatching(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/)
	.filter((id) => !forbidden.includes(id));
const key = fc
	.oneof(
		fc.stringMatching(/^[a-zA-Z0-9_-]{1,8}$/),
		fc.string({
			unit: fc.constantFrom(
				'.',
				'[',
				']',
				'"',
				'\\',
				'{{',
				'}}',
				' ',
				'\n',
				'\u2028',
				'🚀',
				'é',
				'a'
			),
			maxLength: 6
		}),
		fc.string({ unit: 'binary', maxLength: 6 })
	)
	.filter((name) => !forbidden.includes(name));
const keys = fc.array(key, { minLength: 1, maxLength: 7 });
const path = (root: string, names: readonly string[]) => names.reduce(appendReferencePath, root);

describe('reference paths', () => {
	it('read back as the step and keys they were built from', async () => {
		await fc.assert(
			fc.property(stepID, keys, (root, names) => {
				expect(referenceParts(path(root, names))).toEqual([root, ...names]);
			}),
			settings
		);
	});

	it('survive inside a token, whatever their keys contain', async () => {
		await fc.assert(
			fc.property(stepID, keys, fc.constantFrom('', ' '), (root, names, space) => {
				const reference = path(root, names);
				const token = `{{${space}${reference}${space}}}`;
				expect(wholeReferenceToken(token)).toBe(reference);
				expect(
					Array.from(`Hi ${token}, ${token}!`.matchAll(referenceTokens()), (match) => match[1])
				).toEqual([reference, reference]);
			}),
			settings
		);
	});

	it('never reach an object prototype, however the key is written', async () => {
		const spelling = fc
			.constantFrom(...forbidden)
			.chain((name) =>
				fc.constantFrom(
					`.${name}`,
					`[${JSON.stringify(name)}]`,
					`["\\u${name.charCodeAt(0).toString(16).padStart(4, '0')}${name.slice(1)}"]`,
					`.raw name.${name}`
				)
			);
		await fc.assert(
			fc.property(stepID, fc.array(key, { maxLength: 5 }), spelling, (root, names, unsafe) => {
				expect(referenceParts(path(root, names) + unsafe)).toBeUndefined();
			}),
			settings
		);
	});

	it('stop at eight components', async () => {
		await fc.assert(
			fc.property(stepID, fc.array(key, { minLength: 8, maxLength: 10 }), (root, names) => {
				expect(referenceParts(path(root, names))).toBeUndefined();
			}),
			settings
		);
	});
});

it('labels a field with its step and its whole path', async () => {
	await fc.assert(
		fc.property(stepID, keys, fc.nat(6), (root, names, depth) => {
			const known = names.slice(0, depth % names.length);
			const parent = {
				value: path(root, known),
				label: 'Known',
				dynamic: true
			};
			const reference = path(root, names);
			const rest = reference.slice(parent.value.length);
			const label = referenceLabel(reference, [parent]);
			expect(label).toBe(
				known.length > 0 ? `Known${rest}` : `Known: ${rest.startsWith('.') ? rest.slice(1) : rest}`
			);
		}),
		settings
	);
});
