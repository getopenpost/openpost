import { afterEach, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { cleanup, render } from 'vitest-browser-svelte';
import { Calendar } from '@openpost/ui/components/calendar';
import { CalendarDate } from '@internationalized/date';
import AppSelect from './app-select.svelte';
import '../../routes/layout.css';

afterEach(() => {
	cleanup();
	document.documentElement.dir = '';
	document.documentElement.style.fontSize = '';
	document.documentElement.classList.remove('dark');
});

const options = [
	{ value: 'all', label: 'All priorities', icon: 'filter' },
	{ value: 'urgent', label: 'Urgent', icon: 'notification', tone: 'danger' },
	{ value: 'high', label: 'High', icon: 'arrow-up', tone: 'warning', disabled: true },
	{ value: 'normal', label: 'Normal', icon: 'remove' },
	{ value: 'low', label: 'Low', icon: 'arrow-down' }
] as const;

it('uses option labels for typeahead and skips disabled options with the keyboard', async () => {
	await page.viewport(390, 600);
	const onValueChange = vi.fn();
	render(AppSelect, {
		ariaLabel: 'Priority',
		value: 'all',
		options,
		onValueChange
	});
	const trigger = page.getByRole('button', { name: 'Priority' });
	await userEvent.tab();
	await expect.element(trigger).toHaveFocus();
	await userEvent.keyboard('u');
	await expect.element(trigger).toHaveTextContent('Urgent');
	await userEvent.keyboard('{Enter}');
	await expect
		.element(page.getByRole('option', { name: 'High' }))
		.toHaveAttribute('aria-disabled', 'true');
	await userEvent.keyboard('{ArrowDown}{Enter}');
	await expect.element(trigger).toHaveTextContent('Normal');
	expect(onValueChange.mock.calls).toEqual([['urgent'], ['normal']]);
});

it('searches by city or region, restores the committed choice on Escape and submits its value', async () => {
	await page.viewport(320, 600);
	document.documentElement.dir = 'rtl';
	document.documentElement.style.fontSize = '20px';
	document.documentElement.classList.add('dark');
	const form = document.createElement('form');
	document.body.append(form);
	try {
		const onValueChange = vi.fn();
		render(AppSelect, {
			target: form,
			props: {
				ariaLabel: 'Time zone',
				searchable: true,
				options: [
					{ value: 'UTC', label: 'UTC' },
					{ value: 'Europe/Lisbon', group: 'Europe', label: 'Lisbon (Western European Time)' },
					{ value: 'Europe/London', group: 'Europe', label: 'London (United Kingdom Time)' },
					{ value: 'Asia/Seoul', group: 'Asia', label: 'Seoul' }
				],
				value: 'UTC',
				name: 'zone',
				onValueChange
			}
		});
		form.style.padding = '16px';
		const input = page.getByRole('combobox', { name: 'Time zone' });
		await input.click();
		await input.fill('euro');
		await expect.element(page.getByRole('option', { name: /Lisbon/ })).toBeVisible();
		expect(page.getByRole('option', { name: 'UTC' }).elements()).toHaveLength(0);
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(320);
		await input.fill('Tokyo');
		await expect.element(page.getByRole('status')).toHaveTextContent('No results');
		await userEvent.keyboard('{Escape}');
		await expect.element(input).toHaveValue('UTC');
		expect(onValueChange).not.toHaveBeenCalled();
		await input.click();
		await input.fill('lisbon');
		await userEvent.keyboard('{Enter}');
		await expect.element(input).toHaveValue('Lisbon (Western European Time)');
		expect(onValueChange.mock.calls).toEqual([['Europe/Lisbon']]);
		expect(new FormData(form).get('zone')).toBe('Europe/Lisbon');
	} finally {
		form.remove();
	}
});

it('changes the calendar month and year without choosing a day', async () => {
	await page.viewport(320, 580);
	const onValueChange = vi.fn();
	render(Calendar, {
		type: 'single',
		captionLayout: 'dropdown',
		placeholder: new CalendarDate(2025, 2, 20),
		years: [2024, 2025, 2026],
		onValueChange
	});
	await page.getByRole('button', { name: /^month$/i }).click();
	await page.getByRole('option', { name: 'May' }).click();
	await page.getByRole('button', { name: /year/i }).click();
	await page.getByRole('option', { name: '2026' }).click();
	await expect.element(page.getByRole('button', { name: /^month$/i })).toHaveTextContent('May');
	await expect.element(page.getByRole('button', { name: /year/i })).toHaveTextContent('2026');
	expect(onValueChange).not.toHaveBeenCalled();
});
