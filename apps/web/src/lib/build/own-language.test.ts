import { describe, expect, it } from 'vitest';

import { splitMessage } from './own-language.ts';

// Shapes taken from Paraglide 3 message modules.
const head = `/* eslint-disable */
import { getLocale, experimentalStaticLocale } from '../runtime.js';

/** @typedef {{ count: NonNullable<unknown> }} CutsInputs */
`;
const inline = `${head}
export const cuts = /** @type {((inputs: CutsInputs) => LocalizedString)} */ ((i, options = {}) => {
	const locale = experimentalStaticLocale ?? options.locale ?? getLocale()
	if (locale === "fr") return /** @type {LocalizedString} */ (\`Coupes : \${i?.count}\`)
	if (locale === "ar") return /** @type {LocalizedString} */ ("قص")
	return /** @type {LocalizedString} */ (\`Cuts: \${i?.count}\`)
});`;
const shared = `${head}
const en_cuts = /** @type {(inputs: CutsInputs) => LocalizedString} */ (i) => {
	return /** @type {LocalizedString} */ (\`Cuts: \${i?.count}\`)
};

/** @type {(inputs: CutsInputs) => LocalizedString} */
const fr_cuts = en_cuts;

const pt_cuts = /** @type {(inputs: CutsInputs) => LocalizedString} */ (i) => {
	return /** @type {LocalizedString} */ (\`Cortes: \${i?.count}\`)
};

const pt_br2_cuts = pt_cuts;

const cuts = /** @type {((inputs: CutsInputs) => LocalizedString)} */ ((inputs, options = {}) => {
	const locale = experimentalStaticLocale ?? options.locale ?? getLocale()
	if (locale === "fr") return fr_cuts(inputs)
	if (locale === "pt") return pt_cuts(inputs)
	if (locale === "pt-BR") return pt_br2_cuts(inputs)
	return en_cuts(inputs)
});
export { cuts as "cuts-made" }`;

describe('splitMessage', () => {
	it('keeps English in the message and takes the other languages out', () => {
		const parts = splitMessage(inline)!;
		expect(Object.fromEntries(parts.translations)).toEqual({
			fr: '(i) => `Coupes : ${i?.count}`',
			ar: '"قص"'
		});
		expect(parts.code(7)).toContain('translated(7, i, options) ?? (`Cuts: ${i?.count}`)');
		expect(parts.code(7)).not.toContain('Coupes');
	});

	it('follows shared texts and leaves out languages that fall back to English', () => {
		const parts = splitMessage(shared)!;
		expect(Object.fromEntries(parts.translations)).toEqual({
			pt: '(i) => `Cortes: ${i?.count}`',
			'pt-BR': '(i) => `Cortes: ${i?.count}`'
		});
		expect(parts.code(0)).toContain('export { cuts as "cuts-made" }');
	});

	it('leaves a message it does not recognise whole', () => {
		expect(
			splitMessage(inline.replace('return /** @type', 'plural(); return /** @type'))
		).toBeNull();
	});
});
