import { describe, expect, it } from 'vitest';
import { PLATFORM_LIMITS } from '@openpost/platform-text';
import { getPlatform } from './_marketing';

describe('marketing capability claims', () => {
	it('states the catalogue text limits on platform pages', () => {
		for (const platform of [
			'x',
			'mastodon',
			'pixelfed',
			'bluesky',
			'linkedin',
			'threads',
			'facebook',
			'instagram',
			'tiktok',
			'youtube',
			'telegram',
			'discord'
		] as const) {
			const entry = getPlatform(platform);
			expect(entry).toBeDefined();
			const charLimit = PLATFORM_LIMITS[platform].charLimit.toLocaleString('en-US');
			const statesLimit = [...entry!.limits, ...entry!.formats.map((format) => format.text)].some(
				(text) => text.includes(charLimit)
			);
			expect(statesLimit, `${platform} states its catalogue text limit`).toBe(true);
		}
	});
});
