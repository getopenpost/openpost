import { imageEditorQueryKeys } from '@openpost/query-catalog';
import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import type { ImageEditorBrandKit } from '#lib/image-editor/types.ts';
import { queryClient } from '#lib/query/client.ts';
import BrandSettingsTab from './BrandSettingsTab.svelte';
import '../../../routes/layout.css';

afterEach(() => {
	cleanup();
	queryClient.clear();
});

function cacheKit(workspaceID: string, name: string, overrides: Partial<ImageEditorBrandKit> = {}) {
	queryClient.setQueryData<ImageEditorBrandKit>(imageEditorQueryKeys.brandKit(workspaceID), {
		id: workspaceID,
		workspace_id: workspaceID,
		name,
		exists: true,
		revision: 1,
		can_edit: true,
		colors: [{ id: 'primary', name, value: '#9e460a' }],
		backgrounds: [],
		text_styles: [],
		fonts: [],
		logos: [],
		...overrides
	});
}

function showKit(workspaceID: string) {
	return render(
		BrandSettingsTab,
		{ workspaceID, active: true },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
}

it('switches editable colors when both workspaces have a cached brand kit', async () => {
	cacheKit('first', 'Copper');
	cacheKit('second', 'Clay');
	const screen = showKit('first');
	const name = page.getByRole('textbox', { name: 'Color name' });
	await expect.element(name).toHaveValue('Copper');
	await screen.rerender({ workspaceID: 'second' });
	await expect.element(name).toHaveValue('Clay');
});

it('shows repeated background values and long names on a narrow read-only kit', async () => {
	await page.viewport(320, 800);
	cacheKit('shared', 'Copper', {
		can_edit: false,
		backgrounds: ['#ffffff', '#ffffff'],
		fonts: [
			{
				id: 'one',
				media_id: 'asset',
				family: 'ExtraLongUnbrokenBrandFontFamilyNameThatDoesNotFit',
				weight: 400,
				style: 'normal'
			}
		]
	});
	showKit('shared');
	await expect.element(page.getByText('Copper')).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	expect(page.getByText('#ffffff').all()).toHaveLength(2);
});
