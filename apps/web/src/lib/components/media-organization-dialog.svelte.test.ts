import { userEvent } from 'vitest/browser';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import MediaOrganizationDialog from './media-organization-dialog.svelte';

function renderDialog() {
	return render(MediaOrganizationDialog, {
		open: true,
		workspaceId: 'ws',
		tags: [
			{
				id: 'events',
				workspace_id: 'ws',
				name: 'Events',
				item_count: 0,
				created_at: '2026-09-01T10:00:00Z'
			}
		],
		onChanged: () => {}
	});
}
it.each(['Cancel', 'Escape'])('restores the draft and edit button after %s', async (action) => {
	const screen = await renderDialog();
	const draft = screen.getByRole('textbox', { name: 'New tag' });
	const edit = screen.getByRole('button', { name: 'Rename Events' });
	await draft.fill('Press');
	await edit.click();
	const rename = screen.getByRole('textbox', { name: 'Rename tag' });
	await expect.element(rename).toHaveFocus();
	await rename.fill('Talks');
	if (action === 'Escape') await userEvent.keyboard('{Escape}');
	else await screen.getByRole('button', { name: 'Cancel' }).click();
	await expect.element(draft).toHaveValue('Press');
	await expect.element(edit).toHaveFocus();
});

it('clears the draft and rename target when switching workspaces', async () => {
	const screen = await renderDialog();
	const draft = screen.getByRole('textbox', { name: 'New tag' });
	await draft.fill('Press');
	await screen.getByRole('button', { name: 'Rename Events' }).click();
	await screen.rerender({ workspaceId: 'other', tags: [] });
	await expect.element(draft).toHaveValue('');
});
