import { describe, expect, it, vi } from 'vitest';
import { UnsavedChangesContext } from './unsaved-changes.svelte';

describe('UnsavedChangesContext', () => {
	it('keeps navigation clear until a registered form is dirty', async () => {
		const changes = new UnsavedChangesContext();
		expect(changes.hasChanges).toBe(false);
		await expect(changes.confirmDiscard()).resolves.toBe(true);
		expect(changes.request).toBeNull();

		changes.set('workspace', true, 'Leave without saving?');
		expect(changes.hasChanges).toBe(true);

		changes.clear('workspace');
		expect(changes.hasChanges).toBe(false);
	});

	it('asks with the registered copy and keeps the changes when the user stays', async () => {
		const discard = vi.fn();
		const changes = new UnsavedChangesContext();
		changes.set('workspace', true, 'Leave without saving?', { onDiscard: discard });

		const answer = changes.confirmDiscard();
		expect(changes.request).toEqual({ message: 'Leave without saving?', blocking: false });
		changes.answer(false);

		await expect(answer).resolves.toBe(false);
		expect(changes.request).toBeNull();
		expect(discard).not.toHaveBeenCalled();
	});

	it('runs discard handlers before resolving a confirmed discard', async () => {
		const discard = vi.fn();
		const changes = new UnsavedChangesContext();
		changes.set('workspace', true, 'Leave without saving?', { onDiscard: discard });

		const answer = changes.confirmDiscard();
		changes.answer(true);

		await expect(answer).resolves.toBe(true);
		expect(discard).toHaveBeenCalledOnce();
	});

	it('blocks discard while a non-discardable operation is running', async () => {
		const changes = new UnsavedChangesContext();
		changes.set('settings', true, 'Unsaved settings');
		changes.set('token', true, 'Wait for token creation.', { discardable: false });

		expect(changes.hasBlockingChanges).toBe(true);
		const answer = changes.confirmDiscard();
		expect(changes.request).toEqual({ message: 'Wait for token creation.', blocking: true });
		changes.answer(true);

		await expect(answer).resolves.toBe(false);
	});

	it('delegates workspace changes to their owner while retaining navigation protection', async () => {
		const changes = new UnsavedChangesContext();
		changes.set('composer', true, 'Unsaved post changes', { guardWorkspaceSwitch: false });

		await expect(changes.confirmDiscard('workspace-switch')).resolves.toBe(true);
		const navigation = changes.confirmDiscard();
		expect(changes.request?.message).toBe('Unsaved post changes');
		changes.answer(false);
		await expect(navigation).resolves.toBe(false);

		changes.set('settings', true, 'Unsaved settings');
		const workspaceSwitch = changes.confirmDiscard('workspace-switch');
		expect(changes.request?.message).toBe('Unsaved settings');
		changes.answer(false);
		await expect(workspaceSwitch).resolves.toBe(false);
	});
});
