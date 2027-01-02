import '../layout.css';
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import type { components } from '#lib/api/types.js';
import { DraftSelection } from './draft-selection.svelte.ts';
import { PostCommands } from './post-commands.svelte.ts';
import PostGrid from './post-grid.svelte';
import { postItem } from './post-item.ts';

const errors: string[] = [];
const collect = (event: ErrorEvent) => {
	errors.push(event.message);
	event.preventDefault();
};

afterEach(() => {
	window.removeEventListener('error', collect);
	errors.length = 0;
});

function post(id: string, title: string): components['schemas']['PublicationResponse'] {
	return {
		id,
		workspace_id: 'ws-1',
		created_by: 'user-1',
		title,
		intent: 'post',
		creation_preset: 'post',
		creation_source: 'web',
		content_profile: 'text',
		source_text: title,
		status: 'published',
		revision: 1,
		random_delay_minutes: 0,
		random_delay_inherited: true,
		metadata: {},
		created_at: '2026-09-01T10:00:00Z',
		updated_at: '2026-09-01T10:00:00Z',
		renditions: [],
		segments: [],
		media: [
			{
				id: 'shared-video',
				mime_type: 'video/mp4',
				poster_thumbnail_url: '/media/shared-video/poster-that-is-gone',
				url: '/media/shared-video',
				original_filename: 'launch.mp4',
				size: 1,
				width: 1920,
				height: 1080,
				aspect_ratio: '16:9',
				duration_ms: 1000,
				frame_rate: 30,
				dominant_type: 'video',
				analysis_status: 'ready',
				public_url_ready: true,
				public_url_status: 200
			}
		],
		repost_override: { mode: 'inherit' }
	};
}

it('leaves out a lost picture that two posts share', async () => {
	window.addEventListener('error', collect);
	const { container } = render(PostGrid, {
		posts: [postItem(post('a', 'Launch day')), postItem(post('b', 'Launch day, again'))],
		accounts: [],
		commands: new PostCommands(() => undefined),
		selection: new DraftSelection(),
		now: Date.parse('2026-09-02T10:00:00Z')
	});
	const pictures = [...container.querySelectorAll('img')];
	expect(pictures).toHaveLength(2);
	// Both pictures fail before the page has drawn again.
	for (const picture of pictures) picture.dispatchEvent(new Event('error'));
	await expect.poll(() => container.querySelectorAll('img').length).toBe(0);
	await expect.element(page.getByText('Launch day, again')).toBeVisible();
	expect(errors).toEqual([]);
});
