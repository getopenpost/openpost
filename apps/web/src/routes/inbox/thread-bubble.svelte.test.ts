import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import ThreadBubble from './thread-bubble.svelte';

it('links only the attachments a browser may open', async () => {
	const { container } = await render(ThreadBubble, {
		now: 0,
		attachments: [
			{ name: 'notes.pdf', url: 'https://files.example/notes.pdf' },
			{ name: 'other.pdf', url: 'ftp://files.example/other.pdf' },
			{ url: '' }
		]
	});
	await expect
		.element(page.getByRole('link', { name: 'notes.pdf' }))
		.toHaveAttribute('href', 'https://files.example/notes.pdf');
	await expect.element(page.getByText('other.pdf')).toBeVisible();
	await expect.element(page.getByText('Attachment', { exact: true })).toBeVisible();
	expect(container.querySelectorAll('a')).toHaveLength(1);
});
