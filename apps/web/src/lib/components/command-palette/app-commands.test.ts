import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Workspace } from '#lib/api/client.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { UnsavedChangesContext } from '#lib/unsaved-changes.svelte.ts';
import { createAppCommandProvider } from './app-commands';

function makeWorkspace(id: string, name: string): Workspace {
	return {
		id,
		name,
		avatar_url: '',
		color: '#f97316',
		created_at: '2026-08-09T00:00:00Z',
		organization_id: 'org-1',
		organization_name: 'Org',
		organization_role: 'owner',
		role: 'admin',
		can_edit: true,
		can_connect: true,
		can_approve: true,
		sso_authenticated: false,
		sso_identity_linked: false,
		review_only_access: false,
		sso_required: false
	};
}

function findSwitchCommand(unsavedChanges: UnsavedChangesContext | null, targetId: string) {
	const provider = createAppCommandProvider({
		shellDialogs: () => true,
		isInstanceAdmin: () => false,
		showHostedBilling: false,
		unsavedChanges
	});
	const workspaceGroup = provider().find((group) => group.id === 'workspace');
	const command = workspaceGroup?.items.find((item) => item.id === `workspace:switch:${targetId}`);
	if (!command) throw new Error(`Missing switch command for ${targetId}`);
	return command;
}

describe('app command palette workspace switching', () => {
	const current = makeWorkspace('ws-a', 'Alpha');
	const target = makeWorkspace('ws-b', 'Beta');

	afterEach(() => {
		workspaceCtx.workspaces = [];
		workspaceCtx.currentWorkspace = null;
		vi.restoreAllMocks();
	});

	it('waits for the unsaved-changes dialog and cancels switching when the user stays', async () => {
		workspaceCtx.workspaces = [current, target];
		workspaceCtx.currentWorkspace = current;
		const setWorkspace = vi.spyOn(workspaceCtx, 'setWorkspace').mockResolvedValue(true);
		const unsavedChanges = new UnsavedChangesContext();
		unsavedChanges.set('editor', true, 'Leave without saving?');

		const command = findSwitchCommand(unsavedChanges, target.id);
		const pending = command.run();

		expect(unsavedChanges.request).toEqual({
			message: 'Leave without saving?',
			blocking: false
		});
		expect(setWorkspace).not.toHaveBeenCalled();

		unsavedChanges.answer(false);
		await pending;

		expect(setWorkspace).not.toHaveBeenCalled();
	});

	it('drops a switch when access to the target disappears during confirmation', async () => {
		workspaceCtx.workspaces = [current, target];
		workspaceCtx.currentWorkspace = current;
		const switchTo = vi.spyOn(workspaceCtx, 'setWorkspace').mockResolvedValue(true);
		const changes = new UnsavedChangesContext();
		changes.set('editor', true, 'Leave without saving?');
		const pending = findSwitchCommand(changes, target.id).run();
		workspaceCtx.workspaces = [current];
		changes.answer(true);
		await pending;
		expect(switchTo).not.toHaveBeenCalled();
	});

	it('switches workspace after the user confirms discarding unsaved changes', async () => {
		workspaceCtx.workspaces = [current, target];
		workspaceCtx.currentWorkspace = current;
		const setWorkspace = vi.spyOn(workspaceCtx, 'setWorkspace').mockResolvedValue(true);
		const onDiscard = vi.fn();
		const unsavedChanges = new UnsavedChangesContext();
		unsavedChanges.set('editor', true, 'Leave without saving?', { onDiscard });

		const command = findSwitchCommand(unsavedChanges, target.id);
		const pending = command.run();

		expect(unsavedChanges.request).toEqual({
			message: 'Leave without saving?',
			blocking: false
		});
		expect(setWorkspace).not.toHaveBeenCalled();

		unsavedChanges.answer(true);
		await pending;

		expect(onDiscard).toHaveBeenCalledOnce();
		expect(setWorkspace).toHaveBeenCalledOnce();
		expect(setWorkspace).toHaveBeenCalledWith(target);
	});
});
