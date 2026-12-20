import { expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { getLocale, setLocale } from '#lib/paraglide/runtime.js';
import LanguageSwitcher from './language-switcher.svelte';
import '../../routes/layout.css';

it('keeps the active language identifiable on a narrow phone with enlarged text', async () => {
	const root = document.documentElement;
	const fontSize = root.style.fontSize;
	const locale = getLocale();
	await page.viewport(320, 568);
	try {
		root.style.fontSize = '32px';
		await setLocale('pt-BR', { reload: false });
		const screen = await render(LanguageSwitcher, { compact: true });
		const trigger = screen.getByRole('button');
		await trigger.click();
		const menu = page.getByRole('menu');
		await expect.element(menu).toBeVisible();
		await expect
			.poll(() => menu.element().getBoundingClientRect().width)
			.toBeLessThanOrEqual(innerWidth);
		await expect
			.element(page.getByRole('menuitemradio', { name: 'Português do Brasil' }))
			.toHaveAttribute('aria-checked', 'true');
		await expect
			.element(page.getByRole('menuitemradio', { name: 'العربية' }))
			.toHaveAttribute('lang', 'ar');
		await userEvent.keyboard('{Escape}');
		await expect.element(trigger).toHaveFocus();
	} finally {
		root.style.fontSize = fontSize;
		await setLocale(locale, { reload: false });
	}
});
