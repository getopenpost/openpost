import '../layout.css';
import { afterEach, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { QueryClientProvider } from '@tanstack/svelte-query';
import type { MediaListItem, MediaListResult } from '@openpost/query-catalog';
import { client, type Workspace } from '#lib/api/client.ts';
import { queryClient } from '#lib/query/client.ts';
import { mediaQueryAPI } from '#lib/query/media.ts';
import { imageEditorQueryAPI } from '#lib/query/image-editor.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import MediaPage from './+page.svelte';

const workspace: Workspace = {
	id: 'ws-media',
	name: 'Studio',
	avatar_url: '',
	color: '#f97316',
	created_at: '2026-09-01T10:00:00Z',
	organization_id: '',
	organization_name: '',
	organization_role: 'owner',
	role: 'admin',
	can_edit: true,
	can_connect: true,
	can_approve: true,
	sso_required: false,
	sso_authenticated: true,
	sso_identity_linked: true,
	review_only_access: false
};

const name = 'Conferência-Internacional-de-Tecnologia-2026_ورشة-العمل_📸_original-final.png';
const item: MediaListItem = {
	id: 'poster',
	workspace_id: workspace.id,
	original_filename: name,
	mime_type: 'image/png',
	size: 12_000,
	width: 800,
	height: 600,
	alt_text: '',
	is_favorite: false,
	created_at: '2026-09-01T10:00:00Z',
	url: '/media/poster',
	thumbnail_url: '/media/poster/thumb/sm',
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
const button = (name: string) => page.getByRole('button', { name, exact: true });

afterEach(() => {
	workspaceCtx.currentWorkspace = null;
	workspaceCtx.workspaces = [];
	document.documentElement.classList.remove('dark');
	document.documentElement.removeAttribute('dir');
	document.documentElement.style.removeProperty('font-size');
	queryClient.clear();
	vi.restoreAllMocks();
});

async function library(media = [item]) {
	workspaceCtx.currentWorkspace = workspace;
	workspaceCtx.workspaces = [workspace];
	const list = vi
		.spyOn(mediaQueryAPI, 'listMedia')
		.mockResolvedValue({ media, total: media.length });
	vi.spyOn(mediaQueryAPI, 'listMediaTags').mockResolvedValue({ tags: [], can_edit: true });
	vi.spyOn(imageEditorQueryAPI, 'getConfig').mockResolvedValue({
		enabled: true,
		schema_version: 1,
		background_model_base_url: '',
		presets: []
	});
	await render(
		MediaPage,
		{},
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
	await expect.element(button('Open details for ' + name)).toBeInTheDocument();
	return list;
}

it('never offers Restore for a library item while Trash loads', async () => {
	const list = await library();
	const loading = Promise.withResolvers<MediaListResult>();
	list.mockReturnValueOnce(loading.promise);
	await page.getByRole('tab', { name: 'Trash' }).click();
	await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
	const stale = button('Restore ' + name).query();
	loading.resolve({ media: [], total: 0 });
	expect(stale).toBeNull();
	await expect.element(page.getByText('Trash is empty')).toBeVisible();
});

it('cancels a file drag immediately on Escape or window blur', async () => {
	await library();
	const transfer = new DataTransfer();
	transfer.items.add(new File(['poster'], name, { type: 'image/png' }));
	const overlay = page.getByTestId('file-drop-overlay');
	for (const event of [new KeyboardEvent('keydown', { key: 'Escape' }), new Event('blur')]) {
		window.dispatchEvent(new DragEvent('dragover', { dataTransfer: transfer }));
		await tick();
		expect(overlay.query()).not.toBeNull();
		window.dispatchEvent(event);
		await tick();
		expect(overlay.query()).toBeNull();
	}
});

it('sends one favorite toggle for two presses and allows the next change after it settles', async () => {
	const pending = Promise.withResolvers<{ data: { is_favorite: boolean }; response: Response }>();
	const patch = vi
		.spyOn(client, 'PATCH')
		.mockReturnValueOnce(pending.promise)
		.mockResolvedValue({ data: { is_favorite: false }, response: new Response() });
	await library();
	const star = button('Favorite ' + name).element();
	if (!(star instanceof HTMLButtonElement)) throw new Error('Missing favorite button');
	star.click();
	star.click();
	pending.resolve({ data: { is_favorite: true }, response: new Response() });
	await expect
		.element(page.getByRole('button', { name: /Remove .*from favorites/ }))
		.toBeInTheDocument();
	expect(patch).toHaveBeenCalledOnce();
	star.click();
	await expect.element(button('Favorite ' + name)).toBeInTheDocument();
	expect(patch).toHaveBeenCalledTimes(2);
});

it('retains the selection when the server refuses deletion', async () => {
	await page.viewport(320, 800);
	document.documentElement.classList.add('dark');
	document.documentElement.dir = 'rtl';
	document.documentElement.style.fontSize = '20px';
	const list = await library([item, { ...item, id: 'film', original_filename: 'festival.mp4' }]);
	const remove = vi.spyOn(client, 'POST').mockResolvedValue({
		data: { deleted: 1, failed_ids: [item.id] },
		response: new Response()
	});
	await button('Select').click();
	await button('Select all').click();
	list.mockResolvedValue({ media: [item], total: 1 });
	await button('Delete').click();
	await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
	await tick();
	expect(remove).toHaveBeenCalledOnce();
	await expect.element(page.getByText('1 selected')).toBeVisible();
	const bar = page.getByRole('group', { name: 'Selected media actions' }).element();
	expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
	for (const control of bar.querySelectorAll('button')) {
		const bounds = control.getBoundingClientRect();
		expect(bounds.left).toBeGreaterThanOrEqual(bar.getBoundingClientRect().left);
		expect(bounds.right).toBeLessThanOrEqual(bar.getBoundingClientRect().right);
	}
});
