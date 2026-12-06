import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { userEvent } from 'vitest/browser';
import TruncatedText from './truncated-text.svelte';
import '../../routes/layout.css';

const longName = 'command-review-screenshot-final-final.png';

it('shows the full name on hover only when the line cuts it off', async () => {
	const cut = render(TruncatedText, { text: longName, class: 'w-24' });
	await userEvent.hover(cut.getByText(longName));
	await expect
		.poll(() => document.querySelector('[data-slot="tooltip-content"]')?.textContent?.trim())
		.toBe(longName);
	cut.unmount();

	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	try {
		const fits = render(TruncatedText, { text: 'logo.png', class: 'w-80' });
		await userEvent.hover(fits.getByText('logo.png'));
		// Advance past the open delay without a wall-clock wait.
		await vi.runOnlyPendingTimersAsync();
		expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();
	} finally {
		vi.useRealTimers();
	}
});

it('keeps the name out of the tab order', async () => {
	const screen = await render(TruncatedText, { text: longName, class: 'w-24' });
	expect(screen.getByText(longName).element().hasAttribute('tabindex')).toBe(false);
});
