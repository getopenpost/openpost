import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Picker from './picker.fixture.svelte';
import '../../../routes/layout.css';

afterEach(async () => {
	document.documentElement.removeAttribute('dir');
	document.documentElement.style.removeProperty('font-size');
	await page.viewport(1280, 800);
});

it('selects filtered accounts without submitting and clears the search before dismissing', async () => {
	const onsubmit = vi.fn();
	const accounts = [
		'Jo',
		'João Mendes',
		'Jorge Martins',
		'نور الهدى',
		'王秀英',
		'Ólafur',
		'Daniel',
		'🦊 Aleksandra Wiśniewska-Kowalczyk @northwind-industries.example.com'
	];
	const screen = await render(Picker, { accounts, onsubmit });
	const search = screen.getByRole('searchbox');
	const joao = screen.getByRole('checkbox', { name: /João/ });
	const jorge = screen.getByRole('checkbox', { name: /Jorge/ });
	await page.viewport(320, 800);
	document.documentElement.dir = 'rtl';
	document.documentElement.style.fontSize = '200%';

	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
	await search.fill('MENDES joao');
	expect(screen.getByRole('checkbox').elements()).toHaveLength(1);
	await userEvent.keyboard('{Enter}');
	expect(onsubmit).not.toHaveBeenCalled();
	await expect.element(joao).toBeChecked();
	await search.fill('jo');
	await userEvent.keyboard('{ArrowDown}');
	await expect.element(joao).toHaveFocus();
	await userEvent.keyboard('{ArrowDown}{Enter}');
	await expect.element(jorge).toBeChecked();
	await userEvent.keyboard('{ArrowUp}{Enter}');
	await expect.element(joao).not.toBeChecked();
	await userEvent.keyboard('{Escape}');
	await expect.element(search).toHaveFocus();
	await expect.element(search).toHaveValue('');
	await expect.element(jorge).toBeChecked();
});
