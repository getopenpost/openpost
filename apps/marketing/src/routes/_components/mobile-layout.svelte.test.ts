import { afterEach, beforeEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import '../layout.css';
import Faq from '../faq/+page.svelte';
import Pricing from '../pricing/+page.svelte';
import LinkedInFormatter from './tools/LinkedInFormatter.svelte';
import PreviewGenerator from './tools/PreviewGenerator.svelte';

function expectPageToFit() {
	const { scrollWidth, clientWidth } = document.documentElement;
	expect(scrollWidth).toBeLessThanOrEqual(clientWidth + 1);
}

beforeEach(async () => {
	await page.viewport(320, 667);
});

afterEach(async () => {
	document.documentElement.style.removeProperty('font-size');
	await page.viewport(1280, 900);
});

it('keeps an unbroken draft inside the formatter on a phone', async () => {
	const screen = await render(LinkedInFormatter);
	await screen.getByLabelText('LinkedIn post draft').fill('https://example.com/' + 'a'.repeat(500));
	expectPageToFit();
});

it('scrolls a wider social preview inside its own region on a phone', async () => {
	const screen = await render(PreviewGenerator, { initialPlatform: 'linkedin' });
	const region = screen.getByRole('region', { name: 'Scrollable social preview' }).element();
	expect(region.scrollWidth).toBeGreaterThan(region.clientWidth);
	expectPageToFit();
});

it('keeps the FAQ reset action in reach after pasting a long search', async () => {
	const screen = await render(Faq);
	await screen.getByRole('searchbox').fill('x'.repeat(500));
	await expect.element(screen.getByRole('button', { name: 'Show all questions' })).toBeVisible();
	expectPageToFit();
});

it('keeps the plan limits table inside the page with enlarged text', async () => {
	document.documentElement.style.fontSize = '125%';
	const screen = await render(Pricing);
	await screen.getByText('Limits by plan', { exact: true }).first().click();
	await expect.element(screen.getByRole('table')).toBeVisible();
	expectPageToFit();
});
