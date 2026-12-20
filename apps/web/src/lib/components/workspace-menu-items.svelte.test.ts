import { afterEach, expect, it } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import MobileWorkspaceSwitcher from './mobile-workspace-switcher.svelte';

afterEach(() => {
	workspaceCtx.workspaces = [];
	workspaceCtx.currentWorkspace = null;
});

it('keeps the current workspace distinct from keyboard focus and matches names without initials', async () => {
	const currentWorkspaceName = 'Northwind Industries International Editorial Studio Lisbon';
	const otherWorkspaceName = 'Northwind Industries International Editorial Studio Porto';
	workspaceCtx.workspaces = [currentWorkspaceName, otherWorkspaceName, 'Nordic Media'].map(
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
	screen.container.dir = 'rtl';
	await expect.element(screen.getByText(currentWorkspaceName)).toHaveStyle({ direction: 'ltr' });
	trigger.element().focus();
	await userEvent.keyboard('{Enter}');
	const active = screen.getByRole('menuitem', { name: currentWorkspaceName, exact: true });
	const next = screen.getByRole('menuitem', { name: otherWorkspaceName, exact: true });
	await expect.element(active).toHaveFocus();
	await userEvent.keyboard('{ArrowDown}');
	await expect.element(next).toHaveFocus();
	await expect.element(active).toHaveAttribute('aria-current', 'true');
	await expect.element(next).not.toHaveAttribute('aria-current', 'true');
	await userEvent.keyboard('nord');
	await expect
		.element(screen.getByRole('menuitem', { name: 'Nordic Media', exact: true }))
		.toHaveFocus();
	await userEvent.keyboard('{Escape}');
	await expect.element(trigger).toHaveFocus();
});
