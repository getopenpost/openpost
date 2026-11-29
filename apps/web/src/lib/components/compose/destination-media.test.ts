import { describe, expect, it } from 'vitest';
import { destinationMediaRequirement } from './destination-media';

function format(provider: string, minCount: number, allowedMimes: string[]) {
	return {
		provider,
		media: { min_count: minCount, allowed_mimes: allowedMimes }
	};
}

const catalog = [
	format('youtube', 1, ['video/mp4', 'video/quicktime']),
	format('instagram', 1, ['image/jpeg', 'video/mp4']),
	format('x', 0, ['image/jpeg', 'video/mp4']),
	format('linkedin', 0, ['image/jpeg']),
	format('linkedin', 2, ['image/jpeg'])
];

describe('destinationMediaRequirement', () => {
	it('says a video-only network cannot take a text post', () => {
		expect(destinationMediaRequirement('youtube', catalog)).toBe('video');
	});

	it('says a network that needs any attachment needs media', () => {
		expect(destinationMediaRequirement('instagram', catalog)).toBe('media');
	});

	it('accepts text when at least one format allows no media', () => {
		expect(destinationMediaRequirement('x', catalog)).toBeNull();
		expect(destinationMediaRequirement('linkedin', catalog)).toBeNull();
	});

	it('makes no claim about a network missing from the catalog', () => {
		expect(destinationMediaRequirement('bluesky', catalog)).toBeNull();
	});
});
