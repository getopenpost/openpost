import { afterEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import MCPConnectSettings from './MCPConnectSettings.svelte';
import '../../../routes/layout.css';

afterEach(() => {
	cleanup();
});

it('updates the MCP address and CLI snippet for everyday, everything, and picked groups', async () => {
	await page.viewport(1280, 800);
	render(MCPConnectSettings, { origin: 'https://app.openpo.st' });

	const urlInput = page.getByTestId('mcp-endpoint-url');
	const snippetInput = page.getByTestId('mcp-bridge-snippet');
	const trigger = page.getByTestId('mcp-tools-trigger');

	await expect.element(trigger).toHaveTextContent('Everyday tools');
	await expect.element(urlInput).toHaveValue('https://app.openpo.st/mcp');
	await expect.element(snippetInput).toHaveValue('openpost-mcp');

	await trigger.click();
	await page.getByRole('menuitemradio', { name: 'Everything' }).click();
	await expect.element(trigger).toHaveTextContent('Everything');
	await expect.element(urlInput).toHaveValue('https://app.openpo.st/mcp?tools=all');
	await expect.element(snippetInput).toHaveValue('openpost-mcp --tools all');

	await trigger.click();
	await page.getByLabelText('Video').click();
	await page.getByLabelText('Publishing').click();
	await expect.element(urlInput).toHaveValue('https://app.openpo.st/mcp?tools=publishing,video');
	await expect.element(snippetInput).toHaveValue('openpost-mcp --tools publishing,video');

	await page.getByRole('menuitemradio', { name: 'Everyday tools' }).click();
	await expect.element(urlInput).toHaveValue('https://app.openpo.st/mcp');
	await expect.element(snippetInput).toHaveValue('openpost-mcp');
});

it('fits cleanly at 320px width without horizontal overflow', async () => {
	await page.viewport(320, 800);
	render(MCPConnectSettings, { origin: 'https://app.openpo.st' });

	await expect.element(page.getByText('What can this AI see?')).toBeVisible();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
});
