import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import Fixture from './analytics-network-profile.fixture.svelte';
import '../../routes/layout.css';

const shots = '__screenshots__/network-profile';

function rowsText(root: HTMLElement) {
	return [...root.querySelectorAll('li')].map((row) => row.innerText.replace(/\s+/g, ' ').trim());
}

for (const { name, viewport, width } of [
	{ name: 'desktop-half', viewport: [1280, 900], width: 410 },
	{ name: 'narrow-card', viewport: [1280, 900], width: 275 },
	{ name: 'phone-320', viewport: [320, 900], width: 288 }
] as const) {
	it(`ranks comparable networks without sideways scroll (${name})`, async () => {
		await page.viewport(viewport[0], viewport[1]);
		const screen = await render(Fixture, { width });
		const root = screen.getByTestId('analytics-network-profile').element();
		if (!(root instanceof HTMLElement)) throw Error('Missing network profile');

		expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth);
		expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(viewport[0]);
		// Full names ranked by visibility; unmeasured networks sink instead of reading as zero.
		expect(rowsText(root)).toEqual([
			'Threads 5.9K',
			'LinkedIn 3.6K',
			'X 390',
			'Mastodon 140',
			'TikTok 0',
			'Instagram Not measured'
		]);
		await page.screenshot({
			path: `${shots}/${name}-visibility.png`,
			element: root.parentElement!
		});

		const pick = async (label: string) => {
			await page.elementLocator(root.querySelector('[aria-label="Sort by"]')!).click();
			await page.getByRole('option', { name: label }).click();
		};
		await pick('Followers');
		await expect.poll(() => rowsText(root).join(' ')).not.toContain('YouTube');
		await pick('Follower growth');
		await expect.poll(() => rowsText(root)[0]).toBe('LinkedIn +750');
		expect(rowsText(root).slice(-2)).toEqual(['X −12', 'Instagram Not measured']);
		await page.screenshot({
			path: `${shots}/${name}-growth.png`,
			element: root.parentElement!
		});

		// Threads engagement from an account without visibility stays out of its rate.
		await pick('Engagement rate');
		await expect
			.poll(() => rowsText(root))
			.toEqual([
				'Mastodon 2.1%',
				'X 1.8%',
				'Threads 1.1%',
				'LinkedIn 1.1%',
				'TikTok Not measured',
				'Instagram Not measured'
			]);
		expect(root.scrollWidth).toBeLessThanOrEqual(root.clientWidth);
	});
}
