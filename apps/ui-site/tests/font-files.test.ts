import { expect, test } from 'bun:test';
import { guessFont } from '../src/lib/theme-panel/font-files.ts';

test.each([
	['Nunito-SemiBoldItalic.woff2', { family: 'Nunito', weights: [600], style: 'italic' }],
	[
		'Bricolage_Grotesque-ExtraBold.woff2',
		{ family: 'Bricolage Grotesque', weights: [800], style: 'normal' }
	],
	['fraunces-v31-latin-500.woff2', { family: 'fraunces v31', weights: [500], style: 'normal' }],
	[
		'Recursive[wght].woff2',
		{ family: 'Recursive', weights: [400, 500, 600, 700], style: 'normal' }
	],
	[
		'Brico-VariableFont_wght.woff2',
		{ family: 'Brico', weights: [400, 500, 600, 700], style: 'normal' }
	],
	['-Bold.woff2', { family: 'My font', weights: [700], style: 'normal' }]
] as const)('%s', (name, guess) => {
	expect(guessFont(name)).toEqual({ ...guess, weights: [...guess.weights] });
});
