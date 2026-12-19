import { QueryClientProvider } from '@tanstack/svelte-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { workspaceSettingsQueryAPI } from '#lib/query/workspace-settings.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import CommentTriageSettings from './CommentTriageSettings.svelte';
import '../../../routes/layout.css';

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	queryClient.clear();
});

function showTriage() {
	return render(
		CommentTriageSettings,
		{ workspaceId: 'studio' },
		{ wrapper: QueryClientProvider, wrapperProps: { client: queryClient } }
	);
}

it('keeps keyboard focus and prevents repeat changes while comment labels save', async () => {
	await page.viewport(320, 800);
	const save = Promise.withResolvers<Response>();
	vi.spyOn(workspaceSettingsQueryAPI, 'getCommentTriage')
		.mockResolvedValueOnce({ available: true, enabled: false })
		.mockResolvedValue({ available: true, enabled: true });
	const request = vi.spyOn(client, 'PUT').mockImplementation(async () => ({
		data: undefined,
		response: await save.promise
	}));
	const { container } = showTriage();
	container.style.padding = '16px';
	const checkbox = page.getByRole('checkbox', {
		name: m.engagement_triage_title()
	});
	await expect.element(checkbox).toBeVisible();
	await userEvent.tab();
	await userEvent.keyboard(' ');
	await expect.element(checkbox).toHaveAttribute('aria-busy', 'true');
	expect(request).toHaveBeenCalledWith('/engagement/triage', {
		body: { workspace_id: 'studio', enabled: true }
	});
	expect(checkbox.element()).toBeChecked();
	expect(checkbox.element()).toHaveFocus();
	await userEvent.keyboard(' ');
	expect(request).toHaveBeenCalledTimes(1);
	expect(checkbox.element()).toBeChecked();
	save.resolve(new Response(null, { status: 204 }));
	await expect.element(checkbox).toHaveAttribute('aria-busy', 'false');
	await expect.element(checkbox).toBeChecked();
	await expect.element(checkbox).toHaveFocus();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
});

it('lets admins turn labels off when the model is unavailable and restores the setting on failure', async () => {
	vi.spyOn(workspaceSettingsQueryAPI, 'getCommentTriage').mockResolvedValue({
		available: false,
		enabled: true
	});
	const save = Promise.withResolvers<never>();
	const request = vi.spyOn(client, 'PUT').mockReturnValue(save.promise);
	showTriage();
	const checkbox = page.getByRole('checkbox', {
		name: m.engagement_triage_title()
	});
	await expect.element(checkbox).toBeChecked();
	await page.getByText(m.engagement_triage_unavailable()).click();
	expect(request).toHaveBeenCalledWith('/engagement/triage', {
		body: { workspace_id: 'studio', enabled: false }
	});
	expect(checkbox.element()).not.toBeChecked();
	vi.spyOn(console, 'error').mockImplementationOnce(() => {});
	save.reject(new Error('Offline'));
	await expect.element(checkbox).toHaveAttribute('aria-busy', 'false');
	await expect.element(checkbox).toBeChecked();
});
