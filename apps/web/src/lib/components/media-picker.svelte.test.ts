import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { openPostQueryDefaults, type MediaListItem } from '@openpost/query-catalog';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { UserFacingError } from '#lib/errors.ts';
import { render } from 'vitest-browser-svelte';
import { listMemeTemplates, memeGeneratorAPI } from '#lib/meme-generator/api.ts';
import MediaPicker from './media-picker.svelte';
import ResavedOwner from './media-picker-resaved-owner.fixture.svelte';

function makeMediaItem(index: number): MediaListItem {
	const id = `media-${index + 1}`;
	return {
		id,
		workspace_id: 'ws-1',
		mime_type: 'image/jpeg',
		size: 12_000,
		original_filename: `photo-${index + 1}.jpg`,
		width: 800,
		height: 600,
		alt_text: '',
		is_favorite: false,
		created_at: '2026-09-01T10:00:00Z',
		url: `/media/${id}`,
		thumbnail_url: `/media/${id}/thumb/sm`,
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
	};
}

it('pages past 100 library files so older media can be selected', async () => {
	const total = 125;
	const items = Array.from({ length: total }, (_, index) => makeMediaItem(index));
	const listMedia = vi.fn(async (_workspaceId, filters) => ({
		media: items.slice(filters.offset, filters.offset + filters.limit),
		total
	}));
	const listTags = vi.fn(async () => ({ tags: [], can_edit: true }));
	const onConfirm = vi.fn();
	const client = new QueryClient({ defaultOptions: openPostQueryDefaults });

	await render(
		MediaPicker,
		{
			open: true,
			workspaceId: 'ws-1',
			onConfirm,
			services: {
				listMedia,
				listTags,
				listTemplates: listMemeTemplates,
				memeAPI: memeGeneratorAPI
			}
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client } }
	);

	await expect.element(page.getByRole('button', { name: 'Select photo-1.jpg' })).toBeVisible();
	expect(listMedia).toHaveBeenCalledTimes(1);

	const loadMore = page.getByRole('button', { name: 'Load more' });
	while (await loadMore.query()) {
		await loadMore.click();
		await expect.poll(() => listMedia.mock.calls.length).toBeGreaterThanOrEqual(2);
		if (await page.getByRole('button', { name: 'Select photo-125.jpg' }).query()) break;
	}

	const oldest = page.getByRole('button', { name: 'Select photo-125.jpg' });
	await expect.element(oldest).toBeVisible();
	await oldest.click();
	await page.getByRole('button', { name: 'Add media' }).click();

	expect(onConfirm).toHaveBeenCalledWith(
		['media-125'],
		[expect.objectContaining({ id: 'media-125' })]
	);
	expect(listMedia.mock.calls.map(([, filters]) => filters.offset)).toEqual([0, 40, 80, 120]);
});

it('starts with the new workspace selection and ignores the last workspace confirmation', async () => {
	const pending = Promise.withResolvers<boolean>();
	const onConfirm = vi.fn(() => pending.promise);
	const screen = await render(
		MediaPicker,
		{
			open: true,
			workspaceId: 'ws-1',
			onConfirm,
			services: {
				listMedia: async (id) => ({
					media: [{ ...makeMediaItem(id === 'ws-1' ? 0 : 1), workspace_id: id }],
					total: 1
				}),
				listTags: async () => ({ tags: [], can_edit: true }),
				listTemplates: listMemeTemplates,
				memeAPI: memeGeneratorAPI
			}
		},
		{
			wrapper: QueryClientProvider,
			wrapperProps: { client: new QueryClient({ defaultOptions: openPostQueryDefaults }) }
		}
	);
	await page.getByRole('button', { name: 'Select photo-1.jpg' }).click();
	const add = page.getByRole('button', { name: 'Add media' });
	await add.click();
	await screen.rerender({ workspaceId: 'ws-2' });
	await page.getByRole('button', { name: 'Select photo-2.jpg' }).click();
	expect(add.element()).toBeEnabled();
	pending.resolve(true);
	await pending.promise;
	await new Promise((resolve) => requestAnimationFrame(resolve));
	await expect.element(page.getByRole('dialog')).toBeVisible();
	await add.click();
	expect(onConfirm).toHaveBeenLastCalledWith(
		['media-2'],
		[expect.objectContaining({ id: 'media-2' })]
	);
});

it('keeps what was picked when the document behind it is saved meanwhile', async () => {
	const screen = await render(
		ResavedOwner,
		{
			onConfirm: vi.fn(),
			services: {
				listMedia: async () => ({ media: [makeMediaItem(0)], total: 1 }),
				listTags: async () => ({ tags: [], can_edit: true }),
				listTemplates: listMemeTemplates,
				memeAPI: memeGeneratorAPI
			}
		},
		{
			wrapper: QueryClientProvider,
			wrapperProps: { client: new QueryClient({ defaultOptions: openPostQueryDefaults }) }
		}
	);
	const photo = page.getByRole('button', { name: 'Select photo-1.jpg' });
	await photo.click();
	screen.component.save();
	await new Promise((resolve) => requestAnimationFrame(resolve));
	await expect.element(photo).toHaveAttribute('aria-pressed', 'true');
	await expect.element(page.getByRole('button', { name: 'Add media' })).toBeEnabled();
});

it('ignores a late editor error from the last workspace', async () => {
	const create = Promise.withResolvers<void>();
	const screen = await render(
		MediaPicker,
		{
			open: true,
			workspaceId: 'ws-1',
			onConfirm: vi.fn(),
			onCreate: () => create.promise,
			services: {
				listMedia: async () => ({ media: [], total: 0 }),
				listTags: async () => ({ tags: [], can_edit: true }),
				listTemplates: listMemeTemplates,
				memeAPI: memeGeneratorAPI
			}
		},
		{
			wrapper: QueryClientProvider,
			wrapperProps: { client: new QueryClient({ defaultOptions: openPostQueryDefaults }) }
		}
	);
	await page.getByRole('button', { name: 'Design an image' }).click();
	await screen.rerender({ workspaceId: 'ws-2' });
	create.reject(new UserFacingError('Old image editor failure'));
	await new Promise((resolve) => requestAnimationFrame(resolve));
	expect(document.body.textContent).not.toContain('Old image editor failure');
});
