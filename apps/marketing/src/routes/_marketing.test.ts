import { describe, expect, it } from 'vitest';
import { PLATFORM_LIMITS } from '@openpost/platform-text';
import { marketingRouteManifest } from '@openpost/social-images/marketing';
import { getPlatform, tools } from './_marketing';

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

	it('keeps marketing tool names and slugs aligned with the social-images route manifest', () => {
		const manifestTools = marketingRouteManifest.filter((entry) => entry.kind === 'tool');
		expect(tools.map((tool) => `/tools/${tool.slug}`)).toEqual(
			manifestTools.map((entry) => entry.path)
		);
		for (const tool of tools) {
			const entry = manifestTools.find((candidate) => candidate.path === `/tools/${tool.slug}`);
			expect(entry, `manifest entry for ${tool.slug}`).toBeDefined();
			expect(entry!.socialTitle, `socialTitle parity for ${tool.slug}`).toBe(tool.name);
			expect(entry!.subject, `subject parity for ${tool.slug}`).toBe(tool.name);
			expect(tool.description.trim().length, `description for ${tool.slug}`).toBeGreaterThan(0);
			expect(entry!.description.trim().length, `SEO description for ${tool.slug}`).toBeGreaterThan(
				0
			);
		}
	});
});
