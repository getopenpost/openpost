import { QueryClient, QueryClientProvider } from '@tanstack/svelte-query';
import { SvelteMap } from 'svelte/reactivity';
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

it('lists and opens only what answers the current search when results arrive later', async ({
	onTestFinished
}) => {
	const opened: string[] = [];
	const answers = new SvelteMap([['cobalt', 'One brush stroke of cobalt']]);
	onTestFinished(() => commandPalette.close());
	onTestFinished(
		registerCommandProvider('found', () => {
			const label = answers.get(commandPalette.query);
			if (!label) return [];
			const item = { id: label, label, run: () => void opened.push(label) };
			return [{ id: 'found', heading: 'Found', items: [item] }];
		})
	);
	await render(
		CommandPalette,
		{ shellDialogs: false, isInstanceAdmin: false, showHostedBilling: false },
		{ wrapper: QueryClientProvider, wrapperProps: { client: new QueryClient() } }
	);
	commandPalette.open();
	const input = page.getByRole('combobox', { name: /Search/ });
	await input.fill('cobalt');
	await expect.element(page.getByRole('option', { name: 'One brush stroke' })).toBeVisible();
	await input.fill('eleven');
	answers.set('eleven', 'It took eleven goes');
	const match = page.getByRole('option', { name: 'It took eleven goes' });
	await expect.element(match).toHaveAttribute('aria-selected', 'true');
	await expect
		.element(page.getByRole('option', { name: 'One brush stroke' }))
		.not.toBeInTheDocument();
	await userEvent.keyboard('{Enter}');
	expect(opened).toEqual(['It took eleven goes']);
});
