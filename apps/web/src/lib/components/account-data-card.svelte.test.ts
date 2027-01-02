import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { client } from '#lib/api/client.ts';
import { auth } from '#lib/stores/auth.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { userProfileDefaults } from '#lib/test-fixtures/user-profile.ts';
import AccountDataCard from './account-data-card.svelte';
import '../../routes/layout.css';

const post = vi.spyOn(client, 'POST');
const choice = page.getByRole('checkbox', { name: 'Also end API tokens and connected apps' });

beforeEach(async () => {
	vi.spyOn(workspaceCtx, 'loadWorkspaces').mockRejectedValue(new Error('offline'));
	await auth.setUser({
		...userProfileDefaults,
		id: 'owner',
		username: 'owner',
		email: 'owner@example.com',
		public_profile_enabled: false,
		is_admin: false,
		is_managed: false,
		has_password: true,
		legal_acceptance_required: false,
		email_verified: true,
		created_at: '2026-03-15T12:00:00Z'
	});
});

afterEach(() => {
	cleanup();
	post.mockReset();
	auth.setUser(null);
});

async function openPasswordForm(counts: { apiTokens?: number; connectedApps?: number }) {
	render(AccountDataCard, { email: 'owner@example.com', hasPassword: true, ...counts });
	await page.getByRole('button', { name: 'Change password' }).first().click();
	await page.getByLabelText('Current password').fill('current-password');
	await page.getByLabelText('New password', { exact: true }).fill('a strong passphrase');
	await page.getByLabelText('Confirm new password').fill('a strong passphrase');
}

async function submit(answer: {
	ended: { sessions: number; tokens: number; apps: number };
	api_tokens: number;
	connected_apps: number;
}) {
	post.mockResolvedValue({
		data: { message: 'ok', revoked_sessions: answer.ended.sessions, ...answer },
		response: new Response()
	});
	await page.getByRole('button', { name: 'Change password' }).last().click();
}

it('keeps tokens and apps unless asked, and says what still works', async () => {
	await page.viewport(320, 800);
	await openPasswordForm({ apiTokens: 2, connectedApps: 1 });
	await expect.element(choice).not.toBeChecked();
	await expect.element(choice).toHaveAccessibleDescription('API tokens: 2 · Connected apps: 1');

	await submit({
		ended: { sessions: 3, tokens: 0, apps: 0 },
		api_tokens: 2,
		connected_apps: 1
	});
	const result = page.getByRole('status');
	await expect.element(result).toHaveTextContent('Password changed.');
	for (const line of [
		'Other devices signed out: 3',
		'API tokens still working: 2',
		'Connected apps still working: 1'
	]) {
		await expect.element(result).toHaveTextContent(line);
	}
	await expect.element(result).not.toHaveTextContent('ended');
	expect(post).toHaveBeenCalledWith('/auth/password', {
		body: {
			current_password: 'current-password',
			new_password: 'a strong passphrase',
			reauth_grant: undefined,
			end_apps: false
		}
	});
});

it('ends tokens and apps when the person chooses to', async () => {
	await openPasswordForm({ apiTokens: 2 });
	await choice.click();
	await submit({
		ended: { sessions: 0, tokens: 2, apps: 0 },
		api_tokens: 0,
		connected_apps: 0
	});
	await expect.element(page.getByRole('status')).toHaveTextContent('API tokens ended: 2');
	expect(post.mock.calls[0]?.[1]).toMatchObject({ body: { end_apps: true } });
});

it('does not ask about tokens and apps nobody has', async () => {
	await openPasswordForm({ apiTokens: 0, connectedApps: 0 });
	await expect.element(choice).not.toBeInTheDocument();
});
