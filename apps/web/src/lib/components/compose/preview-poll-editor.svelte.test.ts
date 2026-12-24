import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import { expect, it, vi } from 'vitest';
import PreviewPollEditor from './preview-poll-editor.svelte';

const poll = {
	question: 'Which glaze next?',
	options: [
		{ id: 'a', text: 'Celadon' },
		{ id: 'b', text: 'Tenmoku' }
	],
	duration_seconds: 86400,
	destinations: { threads: { mode: 'native' as const } }
};
const base = {
	settings: {},
	onChange: vi.fn(),
	onLegacyChange: vi.fn(),
	onCustomizeText: vi.fn()
};

it('starts editing at the question', async () => {
	await render(PreviewPollEditor, {
		...base,
		value: poll,
		preview: { question: poll.question, options: ['Celadon', 'Tenmoku'] },
		destination: { id: 'threads', label: 'Threads', fields: [], body: '' }
	});
	await page.getByRole('button', { name: 'Edit poll' }).click();
	await expect.element(page.getByRole('textbox', { name: 'Question' })).toHaveFocus();
});

it('asks once for a version when the account has none', async () => {
	await render(PreviewPollEditor, {
		...base,
		value: { ...poll, destinations: {} },
		destination: {
			id: 'bluesky',
			label: 'Bluesky',
			fields: [],
			body: '',
			error: 'Choose a version for each account before publishing.'
		}
	});
	await expect.element(page.getByText(/cannot publish polls/)).toBeVisible();
	await expect.element(page.getByText(/Choose a version for each account/)).not.toBeInTheDocument();
});
