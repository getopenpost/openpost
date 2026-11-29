import '../../../routes/layout.css';
import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import SegmentedControl from './segmented-control.svelte';

it('keeps a disabled option hoverable with its reason, and never selects it', async () => {
	const onchange = vi.fn();
	const screen = render(SegmentedControl, {
		label: 'Placement',
		value: 'center',
		options: [
			{ value: 'before', label: 'Before cut', disabled: true, title: 'The clips are too short.' },
			{ value: 'center', label: 'Centered' }
		],
		onchange
	});
	const before = screen.getByRole('radio', { name: 'Before cut' });
	await expect.element(before).toHaveAttribute('aria-disabled', 'true');
	await expect.element(before).toHaveAccessibleDescription('The clips are too short.');

	// Not natively disabled, so the pointer still reaches it and its tooltip can open.
	expect(before.element().matches(':disabled')).toBe(false);
	await before.click({ force: true });
	expect(onchange).not.toHaveBeenCalled();
	await expect
		.element(screen.getByRole('radio', { name: 'Centered' }))
		.toHaveAttribute('aria-checked', 'true');
});
