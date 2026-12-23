import { describe, expect, it } from 'vitest';

import { uniquePlatformLimits } from './platform-limits';

describe('uniquePlatformLimits', () => {
	it('leaves less room on Mastodon when the post has a content warning', () => {
		const accounts = [
			{ id: 'mastodon-1', platform: 'mastodon' },
			{ id: 'bluesky-1', platform: 'bluesky' }
		];
		const settings = {
			'mastodon-1': { spoiler_text: 'spoilers 👨‍👩‍👧‍👦' },
			'bluesky-1': { spoiler_text: 'not a Bluesky setting' }
		};

		expect(
			uniquePlatformLimits(accounts, { 'mastodon-1': { text_limit: 500 } }, settings).map(
				({ key, limit, contentWarning }) => ({ key, limit, contentWarning })
			)
		).toEqual([
			{ key: 'mastodon', limit: 490, contentWarning: 10 },
			{ key: 'bluesky', limit: 300, contentWarning: undefined }
		]);
	});
});
