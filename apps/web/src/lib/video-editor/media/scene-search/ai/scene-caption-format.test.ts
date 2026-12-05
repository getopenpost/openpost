import { expect, test } from 'vitest';
import { parseSceneCaptionResponse } from './scene-caption-format';

test('recovers quoted subjects and punctuation from loose model output', () => {
	const result = parseSceneCaptionResponse(
		String.raw`{caption: 'A traveler holds a map', subjects: ['traveler\'s map, folded','guide'], shotType: 'wide shot'}`
	);

	expect(result.text).toBe('A traveler holds a map.');
	expect(result.sceneData?.subjects).toEqual(["traveler's map, folded", 'guide']);
	expect(result.sceneData?.shotType).toBe('wide shot');
});
