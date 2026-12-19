import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import MediaFilterDialog from './media-filter-dialog.svelte';
import { defaultAdvancedFilters } from './media-library.svelte';

it('applies a narrower media type without replaying the old page, search or tags', async () => {
	const value = {
		...defaultAdvancedFilters(),
		page: 2,
		appliedSearch: 'launch',
		tagIDs: ['campaign']
	};
	const onApply = vi.fn();
	await render(MediaFilterDialog, { open: true, value, onApply });
	await page.getByLabelText('Type', { exact: true }).click();
	await page.getByRole('option', { name: 'Videos' }).click();
	await page.getByRole('button', { name: 'Apply filters' }).click();

	expect(onApply).toHaveBeenCalledExactlyOnceWith({
		...defaultAdvancedFilters(),
		mediaType: 'video'
	});
});
