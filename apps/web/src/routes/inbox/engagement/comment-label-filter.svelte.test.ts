import { expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { m } from '#lib/paraglide/messages.js';
import { getLocale, setLocale } from '#lib/paraglide/runtime.js';
import CommentLabelFilter from './comment-label-filter.svelte';
import '../../layout.css';

it('keeps the active comment label in the trigger at large text sizes and clears it by keyboard', async () => {
	await page.viewport(320, 800);
	const root = document.documentElement;
	const fontSize = root.style.fontSize;
	const locale = getLocale();
	try {
		root.style.fontSize = '200%';
		await setLocale('ar', { reload: false });
		const onchange = vi.fn();
		const { container } = await render(CommentLabelFilter, { value: 'suspected_spam', onchange });
		container.style.width = '222px';
		const trigger = page.getByRole('button', { name: m.engagement_triage_filter() });
		await expect.element(trigger).toHaveTextContent(m.engagement_triage_spam());
		const button = trigger.element();
		expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
		expect(button.scrollHeight).toBeLessThanOrEqual(button.clientHeight);

		await trigger.click();
		await expect.element(page.getByRole('listbox')).toHaveStyle({ direction: 'rtl' });
		await userEvent.keyboard('{Home}{Enter}');
		expect(onchange).toHaveBeenCalledExactlyOnceWith(undefined);
	} finally {
		root.style.fontSize = fontSize;
		await setLocale(locale, { reload: false });
	}
});
