import { Checkbox } from '@openpost/ui/components/checkbox';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../routes/layout.css';

it('keeps the mark visible from partial to full selection', async () => {
	const screen = await render(Checkbox, { indeterminate: true, 'aria-label': 'All accounts' });
	const checkbox = screen.getByRole('checkbox', { name: 'All accounts' });
	for (const state of ['mixed', 'true']) {
		await expect.element(checkbox).toHaveAttribute('aria-checked', state);
		const mark = checkbox.element().querySelector('svg');
		await expect.element(mark).toBeVisible();
		await expect.element(mark).not.toHaveStyle({ color: 'rgba(0, 0, 0, 0)' });
		await checkbox.click();
	}
	await expect.element(checkbox).toHaveAttribute('aria-checked', 'false');
	expect(checkbox.element().querySelector('svg')).toBeNull();
});
