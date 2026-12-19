import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import CommandPalette from './command-palette.svelte';
import { commandPalette, registerCommandProvider } from './palette-store.svelte';
import '../../../routes/layout.css';

it('announces the active result while arrow keys skip disabled commands and Enter runs the selection', async ({
	onTestFinished
}) => {
	const run = vi.fn();
	onTestFinished(() => commandPalette.close());
	onTestFinished(
		registerCommandProvider(
			'editor',
			() => [
				{
					id: 'editor',
					heading: 'Editor',
					items: [
						{ id: 'editor:zoom', label: 'Zoom in', run: vi.fn() },
						{
							id: 'editor:split',
							label: 'Split',
							disabled: true,
							reason: 'Select a clip',
							run: vi.fn()
						},
						{ id: 'editor:fit', label: 'Fit to screen', run }
					]
				}
			],
			{ order: -10 }
		)
	);
	await render(
		CommandPalette,
		{
			shellDialogs: false,
			isInstanceAdmin: false,
			showHostedBilling: false
		},
		{ wrapper: QueryClientProvider, wrapperProps: { client: new QueryClient() } }
	);
	commandPalette.open();
	const input = page.getByRole('combobox', { name: /Search/ });
	await expect.element(input).toHaveFocus();
	await expect
		.element(input)
		.toHaveAttribute('aria-controls', page.getByRole('listbox').element().id);
	await expect
		.element(input)
		.toHaveAttribute(
			'aria-activedescendant',
			page.getByRole('option', { name: 'Zoom in' }).element().id
		);
	await userEvent.keyboard('{ArrowDown}');
	const fit = page.getByRole('option', { name: 'Fit to screen' });
	await expect.element(fit).toHaveAttribute('aria-selected', 'true');
	await expect.element(input).toHaveAttribute('aria-activedescendant', fit.element().id);
	await userEvent.keyboard('{Enter}');
	expect(run).toHaveBeenCalledOnce();
	expect(commandPalette.isOpen).toBe(false);
});
