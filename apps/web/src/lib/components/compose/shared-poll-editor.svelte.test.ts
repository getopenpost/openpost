import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import SharedPollEditor from './shared-poll-editor.svelte';

function openPoll() {
	return render(SharedPollEditor, {
		open: true,
		body: 'Next week\nWhich day?',
		destinations: [],
		activeDestinationId: null,
		onOpenChange: vi.fn(),
		onChange: vi.fn(),
		onOpenDestination: vi.fn(),
		onCustomizeText: vi.fn(),
		onLegacySettings: vi.fn()
	});
}

it('shows the full post text when reusing it as the question', async () => {
	await openPoll();
	await page.getByRole('button', { name: /Use post text/ }).click();
	const question = page.getByRole('textbox', { name: 'Question' });
	await expect.element(question).toHaveValue('Next week\nWhich day?');
	await expect.element(question).toHaveFocus();
});

it('keeps focus in the poll when adding or removing options', async () => {
	await openPoll();
	await page.getByRole('button', { name: 'Add option' }).click();
	const third = page.getByRole('textbox', { name: 'Option 3' });
	await expect.element(third).toHaveFocus();
	await third.fill('Friday');
	await page.getByRole('button', { name: 'Remove option 2' }).click();
	const second = page.getByRole('textbox', { name: 'Option 2' });
	await expect.element(second).toHaveFocus();
	await expect.element(second).toHaveValue('Friday');
});
