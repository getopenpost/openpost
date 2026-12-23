import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import MediaFilterPopover from './media-filter-popover.svelte';
import { defaultAdvancedFilters } from './media-library.svelte';

it('applies one choice at once without replaying the page, search, tags or type', async () => {
	const value = {
		...defaultAdvancedFilters(),
		favoritesOnly: false,
		mediaType: 'video',
		page: 2,
		appliedSearch: 'launch',
		tagIDs: ['campaign']
	};
	const onChange = vi.fn();
	await render(MediaFilterPopover, { value, onChange });
	await page.getByRole('button', { name: 'Filters' }).click();
	await page.getByLabelText('Aspect ratio', { exact: true }).click();
	await page.getByRole('option', { name: 'Square' }).click();
	expect(onChange).toHaveBeenCalledExactlyOnceWith({ aspect: 'square' });
});

it('holds back a range whose minimum exceeds its maximum', async () => {
	const onChange = vi.fn();
	await render(MediaFilterPopover, {
		value: { ...defaultAdvancedFilters(), favoritesOnly: false, maxWidth: 500 },
		onChange
	});
	await page.getByRole('button', { name: 'Filters' }).click();
	await page.getByText('Dimensions and date').click();
	const minimum = page.getByLabelText('Min width');
	await minimum.fill('900');
	await page.getByLabelText('Min height').click();
	await expect.element(page.getByRole('alert')).toBeVisible();
	expect(onChange).not.toHaveBeenCalled();
	await minimum.fill('300');
	await page.getByLabelText('Min height').click();
	expect(onChange).toHaveBeenLastCalledWith(
		expect.objectContaining({ minWidth: 300, maxWidth: 500 })
	);
});
