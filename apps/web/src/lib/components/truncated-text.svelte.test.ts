import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import TruncatedText from './truncated-text.svelte';
import '../../routes/layout.css';

const longName = 'command-review-screenshot-final-final.png';

it('shows the full name on hover only when the line cuts it off', async () => {
	const cut = await render(TruncatedText, { text: longName, class: 'w-24' });
	await userEvent.hover(cut.getByText(longName));
	await expect
		.poll(() => document.querySelector('[data-slot="tooltip-content"]')?.textContent?.trim())
		.toBe(longName);
	cut.unmount();

	const fits = await render(TruncatedText, { text: 'logo.png', class: 'w-80' });
	await userEvent.hover(fits.getByText('logo.png'));
	// Give the tooltip's open delay time to pass before checking it stayed closed.
	await new Promise((resolve) => setTimeout(resolve, 900));
	expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();
});

it('keeps the name out of the tab order', async () => {
	const screen = await render(TruncatedText, { text: longName, class: 'w-24' });
	expect(screen.getByText(longName).element().hasAttribute('tabindex')).toBe(false);
});
