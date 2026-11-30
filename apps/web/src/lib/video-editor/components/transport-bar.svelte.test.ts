import '../../../routes/layout.css';
import { expect, test } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page, userEvent } from 'vitest/browser';
import TransportBarFixture from './transport-bar.fixture.svelte';

test('closes the Go to time tooltip once a typed time is applied', async () => {
	const screen = render(TransportBarFixture);
	await userEvent.click(screen.getByRole('button', { name: /^Go to time,/ }));
	await userEvent.fill(screen.getByRole('textbox', { name: 'Go to time' }), '00:00:00:00');
	await userEvent.keyboard('{Enter}');
	await expect.element(screen.getByRole('button', { name: /^Go to time,/ })).toBeVisible();
	// The pointer never crosses the restored control on its way to another one.
	await userEvent.hover(screen.getByRole('button', { name: 'Play' }));
	// Outlast the app's tooltip open delay.
	await new Promise((resolve) => setTimeout(resolve, 1200));
	expect(page.getByText('Go to time', { exact: true }).elements()).toHaveLength(0);
});
