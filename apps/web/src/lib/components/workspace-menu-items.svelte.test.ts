import { afterEach, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import MobileWorkspaceSwitcher from './mobile-workspace-switcher.svelte';

afterEach(() => {
	workspaceCtx.workspaces = [];
	workspaceCtx.currentWorkspace = null;
});

it('matches typed workspace names independently of avatar initials', async () => {
	workspaceCtx.workspaces = ['Northwind Industries', 'Nascent Studio', 'Nordic Media'].map(
		(name) => ({
			id: name,
			name,
			avatar_url: '',
			color: '#f97316',
			created_at: '2026-08-09T00:00:00Z',
			organization_id: 'studio',
			organization_name: 'Studio',
			organization_role: 'owner' as const,
			role: 'admin' as const,
			can_edit: true,
			can_connect: true,
			can_approve: true,
			sso_authenticated: false,
			sso_identity_linked: false,
			review_only_access: false,
			sso_required: false
		})
	);
	workspaceCtx.currentWorkspace = workspaceCtx.workspaces[0];
	const screen = await render(MobileWorkspaceSwitcher);
	const trigger = screen.getByRole('button', { name: /Switch workspace/ });
	trigger.element().focus();
	await userEvent.keyboard('{Enter}');
	await expect.element(screen.getByRole('menuitem', { name: /Northwind/ })).toHaveFocus();
	await userEvent.keyboard('nord');
	await expect
		.element(screen.getByRole('menuitem', { name: 'Nordic Media', exact: true }))
		.toHaveFocus();
	await userEvent.keyboard('{Escape}');
	await expect.element(trigger).toHaveFocus();
});
