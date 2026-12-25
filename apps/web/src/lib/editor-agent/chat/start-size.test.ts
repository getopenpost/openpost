import { describe, expect, it } from 'vitest';
import { startSize } from './start-size';

describe('the size of a described project', () => {
	it.each([
		['image', 'A story announcing our summer sale', 1080, 1920],
		['image', 'Um post quadrado sobre café', 1080, 1080],
		['image', 'Une image carrée pour la boutique', 1080, 1080],
		['image', 'A thumbnail for my YouTube video', 1280, 720],
		['image', 'Banner 1500x500 for my profile', 1500, 500],
		['image', 'Three tips for founders', 1080, 1350],
		['video', 'A 30 second reel about my course', 1080, 1920],
		['video', 'Um vídeo vertical para o lançamento', 1080, 1920],
		['video', 'A short video that tells the story of our shop', 1920, 1080],
		['video', 'YouTube shorts about cooking', 1080, 1920],
		['video', 'Make it 10x10 bigger', 1920, 1080]
	] as const)('%s: %s', (kind, request, width, height) => {
		expect(startSize(kind, request)).toEqual({ width, height });
	});
});
