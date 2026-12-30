import { describe, expect, it } from 'vitest';
import { cutDifferences, cutPlaces, type SpokenWord } from './cut-differences';

/** One word every half second, from `from`. */
const say = (text: string, from = 0): SpokenWord[] =>
	text
		.split(' ')
		.map((word, index) => ({ text: word, start: from + index / 2, end: from + index / 2 + 0.4 }));
const cutAt = (seconds: number) => ({ start: seconds, end: seconds });

describe('cutDifferences', () => {
	it('says nothing when every word is heard, however it is written', () => {
		expect(
			cutDifferences({
				expected: say('Olá, a rede Wi Fi é rápida.'),
				heard: [
					...say('ola a Rede'),
					{ text: 'wifi', start: 1.5, end: 2.4 },
					...say('e rapida', 2.5)
				],
				cuts: [cutAt(1.95), cutAt(2.45)]
			})
		).toEqual([]);
	});

	it('reports a word that lost its start, with the words around it', () => {
		expect(
			cutDifferences({
				expected: say('a camada de transporte divide os dados'),
				heard: say('a camada de porte divide os dados'),
				cuts: [cutAt(1.45)]
			})
		).toEqual([
			{
				atSeconds: 1.45,
				expected: 'camada de [transporte] divide os',
				heard: 'camada de [porte] divide os'
			}
		]);
	});

	it('reports a word that is gone and a piece that was left behind', () => {
		const expected = say('um dois tres quatro cinco seis');
		expect(
			cutDifferences({
				expected,
				heard: expected.filter((word) => word.text !== 'tres'),
				cuts: [cutAt(0.95)]
			})
		).toEqual([
			{ atSeconds: 0.95, expected: 'um dois [tres] quatro cinco', heard: 'um dois [] quatro cinco' }
		]);
		expect(
			cutDifferences({
				expected,
				heard: [...say('um dois'), { text: 'por', start: 0.92, end: 1 }, ...expected.slice(2)],
				cuts: [cutAt(0.95)]
			})
		).toEqual([
			{ atSeconds: 0.95, expected: 'um dois [] tres quatro', heard: 'um dois [por] tres quatro' }
		]);
	});

	it('leaves out what was only misheard away from a cut', () => {
		expect(
			cutDifferences({
				expected: say('um dois tres quatro cinco seis sete oito'),
				heard: say('um dois tres quatro cinco seis sete coito'),
				cuts: [cutAt(0.95)]
			})
		).toEqual([]);
	});

	it('hears a stray word inside a pause between two cuts', () => {
		expect(
			cutDifferences({
				expected: [...say('um dois'), ...say('tres quatro', 4)],
				heard: [
					...say('um dois'),
					{ text: 'pronto', start: 2.4, end: 2.7 },
					...say('tres quatro', 4)
				],
				cuts: [{ start: 1, end: 4 }]
			})
		).toEqual([
			{ atSeconds: 2.4, expected: 'um dois [] tres quatro', heard: 'um dois [pronto] tres quatro' }
		]);
	});

	it('tells the same difference once when two cuts are close', () => {
		expect(
			cutDifferences({
				expected: say('um dois tres quatro'),
				heard: say('um dez tres quatro'),
				cuts: [cutAt(0.45), cutAt(0.95)]
			})
		).toHaveLength(1);
	});
});

describe('cutPlaces', () => {
	const clip = (from: number, duration: number, sourceStart: number) => ({
		mediaId: 'talk',
		start: from,
		end: from + duration,
		sourceStart,
		sourceEnd: sourceStart + duration
	});

	it('skips a split that plays straight on, and joins the cuts around a pause', () => {
		const clips = [clip(0, 2, 10), clip(2, 3, 12), clip(5, 1, 40), clip(6, 4, 20)];
		expect(
			cutPlaces(clips, [...say('um dois', 1), ...say('tres', 3), ...say('quatro', 6)])
		).toEqual([
			{ start: 0, end: 0 },
			{ start: 5, end: 6 },
			{ start: 10, end: 10 }
		]);
	});
});
