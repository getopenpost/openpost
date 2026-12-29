import type { Samples } from './api.ts';
import { publications, sum } from './posts.ts';
import { allPictures, at, pictureByID, workspaceID, type Picture, type Schemas } from './world.ts';

const favorites = new Set(allPictures.slice(0, 2).map(({ id }) => id));

function postsUsing(mediaID: string) {
	return [...publications.values()].filter((post) =>
		post.segments?.some((part) => part.media?.some(({ id }) => id === mediaID))
	);
}

function item(picture: Picture): Schemas['MediaListItem'] {
	const uses = postsUsing(picture.id);
	return {
		id: picture.id,
		workspace_id: workspaceID,
		url: picture.url,
		thumbnail_url: picture.url,
		alt_text: picture.alt,
		original_filename: picture.file,
		mime_type: 'image/webp',
		asset_kind: 'media',
		width: picture.width,
		height: picture.height,
		size: picture.size,
		created_at: at(-picture.days, '10:40'),
		last_used_at: at(-1, '18:30'),
		tags: picture.tags,
		usage_count: uses.length,
		is_favorite: favorites.has(picture.id),
		can_delete: uses.length === 0,
		analysis_status: 'ready',
		processing_status: 'ready',
		processing_progress: 100,
		public_url_status: 200,
		retention_class: 'library',
		source: 'upload',
		audio_channels: 0,
		bit_rate: 0,
		duration_ms: 0,
		frame_rate: 0,
		rotation: 0
	};
}

const tagNames = [...new Set(allPictures.flatMap(({ tags }) => tags))].toSorted();
const tags = tagNames.map((name, index) => ({
	id: `sample-tag-${index}`,
	name,
	item_count: allPictures.filter((picture) => picture.tags.includes(name)).length,
	workspace_id: workspaceID,
	created_at: '2026-02-01T10:00:00Z'
}));

function find(query: URLSearchParams): Picture[] {
	const words = (query.get('search') ?? '').toLowerCase();
	const wanted = [query.get('tag_id'), ...query.getAll('tag_ids')]
		.flatMap((value) => value?.split(',') ?? [])
		.flatMap((id) => tags.find((tag) => tag.id === id)?.name ?? []);
	const type = query.get('type') ?? '';
	const elsewhere =
		['trash', 'trashed'].includes(query.get('lifecycle') ?? '') ||
		(type !== '' && type !== 'all' && !type.startsWith('image'));
	if (elsewhere) return [];
	return allPictures.filter(
		(picture) =>
			(query.get('filter') !== 'favorites' || favorites.has(picture.id)) &&
			(wanted.length === 0 || wanted.some((name) => picture.tags.includes(name))) &&
			`${picture.file} ${picture.alt}`.toLowerCase().includes(words)
	);
}

export const mediaSamples: Samples = {
	'/media': {
		get: ({ query }) => {
			const found = find(query);
			const offset = Number(query.get('offset')) || 0;
			const limit = Number(query.get('limit')) || 50;
			return { media: found.slice(offset, offset + limit).map(item), total: found.length };
		}
	},
	'/media/metadata': {
		get: ({ query }) => ({
			media: query
				.getAll('media_ids')
				.flatMap((ids) => ids.split(','))
				.flatMap((id) => {
					const picture = pictureByID(id);
					return picture ? [item(picture)] : [];
				})
		})
	},
	'/media/tags': { get: { can_edit: true, tags } },
	'/stock-media/providers': { get: { enabled: false, providers: [] } },
	'/video-project-summaries': { get: [] },
	'/screenshot-templates/designs': { get: { can_edit: true, designs: [], total: 0 } },
	'/image-editor/public-templates': { get: { templates: [] } },
	'/media/storage': {
		get: {
			asset_count: allPictures.length,
			direct_upload_supported: false,
			internal_bytes: 0,
			limit_bytes: 25_000_000_000,
			used_bytes: 1_840_000_000 + sum(allPictures.map(({ size }) => size)),
			upload_limits: {
				brand_font_bytes: 10_000_000,
				default_bytes: 50_000_000,
				video_bytes: 1_000_000_000
			}
		}
	},
	'/media/{id}/favorite': {
		patch: ({ params }) => {
			const is_favorite = !favorites.has(params.id);
			if (is_favorite) favorites.add(params.id);
			else favorites.delete(params.id);
			return { is_favorite };
		}
	},
	'/media/{id}/usage': {
		get: ({ params }) => {
			const usage = postsUsing(params.id).map((post) => ({
				kind: 'publication',
				id: post.id,
				publication_id: post.id,
				label: post.title || 'Post',
				content: post.source_text,
				status: post.status,
				scheduled_at: post.scheduled_at
			}));
			return { count: usage.length, usage };
		}
	}
};
