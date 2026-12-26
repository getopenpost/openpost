import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import PostPicture from '#lib/components/post-picture.svelte';
import MediaTile from '../routes/media/media-tile.svelte';
import type { MediaItem } from '#lib/media-presentation.ts';
import type { Publication } from '#lib/calendar/calendar-item.ts';
import { mediaThumbSizeForCSS, mediaThumbTierURL } from './media-thumbnail.ts';

describe('media thumbnail sizing and lazy loading', () => {
	it('picks the smallest stored tier that covers the CSS size at 2x', () => {
		expect(mediaThumbSizeForCSS(32)).toBe('sm');
		expect(mediaThumbSizeForCSS(40)).toBe('sm');
		expect(mediaThumbSizeForCSS(56)).toBe('sm');
		expect(mediaThumbSizeForCSS(75)).toBe('sm');
		expect(mediaThumbSizeForCSS(76)).toBe('md');
		expect(mediaThumbSizeForCSS(140)).toBe('md');
		expect(mediaThumbSizeForCSS(200)).toBe('md');
		expect(mediaThumbSizeForCSS(220, { maxTier: 'md' })).toBe('md');
		expect(mediaThumbSizeForCSS(220)).toBe('original');

		expect(mediaThumbTierURL('m-1', 'sm')).toBe('/media/m-1/thumb/sm');
		expect(mediaThumbTierURL('m-1', 'md', { trash: true })).toBe('/media/m-1/thumb/md?trash=1');
		expect(mediaThumbTierURL('m-1', 'original')).toBe('/media/m-1');
	});

	it('renders 40px post row pictures with sm thumbnails, lazy loading, and async decoding', async () => {
		const publication: Publication = {
			id: 'pub-1',
			workspace_id: 'ws-1',
			created_by: 'user-1',
			title: 'Launch post',
			intent: 'post',
			creation_preset: 'post',
			creation_source: 'web',
			content_profile: 'text',
			source_text: 'Launch post',
			status: 'draft',
			revision: 1,
			random_delay_minutes: 0,
			random_delay_inherited: true,
			metadata: {},
			created_at: '2026-09-01T10:00:00Z',
			updated_at: '2026-09-01T10:00:00Z',
			repost_override: { mode: 'inherit' },
			media: [
				{
					id: 'img-1',
					mime_type: 'image/jpeg',
					url: '/media/img-1',
					original_filename: 'cover.jpg',
					analysis_status: 'ready',
					aspect_ratio: '4:3',
					dominant_type: 'image',
					duration_ms: 0,
					frame_rate: 0,
					width: 1600,
					height: 1200,
					public_url_ready: true,
					public_url_status: 200,
					size: 12_000
				}
			],
			segments: [],
			renditions: []
		};

		const screen = await render(PostPicture, { publication, class: 'size-10' });
		const img = screen.container.querySelector('img');
		expect(img).not.toBeNull();
		expect(img?.getAttribute('src')).toBe('/media/img-1/thumb/sm');
		expect(img?.getAttribute('loading')).toBe('lazy');
		expect(img?.getAttribute('decoding')).toBe('async');
	});

	it('renders media wall tiles with md thumbnails instead of full-size originals', async () => {
		const media = {
			id: 'img-2',
			workspace_id: 'ws-1',
			mime_type: 'image/jpeg',
			size: 180 * 1024,
			original_filename: 'small-photo.jpg',
			width: 1600,
			height: 1200,
			alt_text: '',
			is_favorite: false,
			created_at: '2026-09-01T10:00:00Z',
			url: '/media/img-2',
			thumbnail_url: '/media/img-2/thumb/sm',
			usage_count: 0,
			can_delete: true,
			processing_status: 'ready',
			processing_progress: 100,
			analysis_status: 'ready',
			duration_ms: 0,
			frame_rate: 0,
			audio_channels: 0,
			bit_rate: 0,
			public_url_status: 0,
			retention_class: 'library',
			rotation: 0,
			source: 'upload',
			asset_kind: 'library',
			tags: []
		} satisfies MediaItem;

		const screen = await render(MediaTile, {
			media,
			trash: false,
			selecting: false,
			selected: false,
			canEdit: true,
			entries: [],
			formatDate: (value) => value,
			onOpen: () => {},
			onSelect: () => {},
			onFavorite: () => {},
			onRestore: () => {},
			onRetry: () => {}
		});
		const img = screen.container.querySelector('img');
		expect(img).not.toBeNull();
		expect(img?.getAttribute('src')).toBe('/media/img-2/thumb/md');
		expect(img?.getAttribute('loading')).toBe('lazy');
		expect(img?.getAttribute('decoding')).toBe('async');
	});
});
