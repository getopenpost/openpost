import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { workspaceSettingsQueryKeys } from '@openpost/query-catalog';
import { queryClient } from '#lib/query/client.ts';
import WorkspaceTeamSettings from './workspace-team-settings.svelte';
import '../../routes/layout.css';

it('shows only matching people and restores invitations when filters are cleared', async () => {
	await page.viewport(320, 900);
	const workspaceID = 'team-filter';
	queryClient.setQueryData(workspaceSettingsQueryKeys.team(workspaceID), {
		can_manage: true,
		current_seats: 7,
		members: Array.from({ length: 6 }, (_, index) => ({
			user_id: String(index),
			display_name: 'Member ' + index,
			email: 'member' + index + '@example.com',
			role: index ? 'editor' : 'admin',
			status: 'active'
		})),
		invitations: [
			{
				id: 'invitation',
				email: 'guest@example.com',
				role: 'viewer',
				status: 'sent',
				email_delivery_status: 'sent',
				expires_at: '2027-01-02T00:00:00Z'
			}
		]
	});
	queryClient.setQueryData(workspaceSettingsQueryKeys.accessAudit(workspaceID, 20), []);
	const screen = await render(WorkspaceTeamSettings, {
		props: {
			workspaceID,
			organizationID: 'org',
			currentUserID: '0',
			active: true
		}
	});
	await expect.element(screen.getByText('guest@example.com')).toBeInTheDocument();
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
	await screen.getByRole('button', { name: 'Filters' }).click();
	await page.getByLabelText('Filter by role').click();
	await page.getByRole('option', { name: 'Editor' }).click();
	await screen.getByLabelText('Search team').click();
	expect(screen.getByText('guest@example.com').query()).toBeNull();
	await screen.getByLabelText('Search team').fill('member1');
	await expect.element(screen.getByText('member1@example.com')).toBeInTheDocument();
	expect(screen.getByText('No pending invitations.').query()).toBeNull();
	await screen.getByRole('button', { name: 'Clear filters' }).click();
	await expect.element(screen.getByText('guest@example.com')).toBeInTheDocument();
});
