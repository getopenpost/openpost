import { expect, test, type Page } from '@playwright/test';

// Run against a built ui-site preview with cd apps/ui-site && bun x playwright test browser.
test.use({
	baseURL: process.env.UI_SITE_URL ?? 'http://127.0.0.1:4311',
	viewport: { width: 320, height: 667 },
	hasTouch: true,
	reducedMotion: 'reduce'
});

async function largeText(page: Page) {
	await page.locator('main section h2').first().waitFor();
	await page.evaluate(() => {
		document.documentElement.dir = 'rtl';
		document.documentElement.style.fontSize = '200%';
	});
}

test('large RTL text leaves the site controls and demo actions reachable', async ({ page }) => {
	await page.goto('/components/button');
	await largeText(page);
	const theme = page.getByRole('button', { name: 'Theme', exact: true });
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
	await expect(theme).toBeInViewport({ ratio: 1 });
	const copy = page.getByRole('button', { name: 'Copy', exact: true }).first();
	await copy.scrollIntoViewIfNeeded();
	await expect(copy).toBeInViewport({ ratio: 1 });
	await theme.click();
	await expect(page.getByRole('button', { name: 'More', exact: true })).toBeInViewport({
		ratio: 1
	});
});

for (const [slug, control] of [
	['card', 'Open campaign'],
	['editor-controls', 'End']
]) {
	test(`${slug} keeps its controls inside the demo at large text sizes`, async ({ page }) => {
		await page.goto(`/components/${slug}`);
		await largeText(page);
		const action = page
			.locator('main section')
			.first()
			.getByRole(slug === 'card' ? 'button' : 'radio', { name: control, exact: true });
		expect(
			await action.evaluate((el) => {
				const box = el.getBoundingClientRect();
				for (let parent = el.parentElement; parent; parent = parent.parentElement) {
					const overflow = getComputedStyle(parent).overflowX;
					if (overflow === 'auto' || overflow === 'scroll') break;
					if (overflow !== 'hidden' && overflow !== 'clip') continue;
					const bounds = parent.getBoundingClientRect();
					if (box.left < bounds.left - 1 || box.right > bounds.right + 1) return false;
				}
				return true;
			})
		).toBe(true);
	});
}

test('starting over clears an invalid hex edit even when the brand color is unchanged', async ({
	page
}) => {
	await page.goto('/components/button');
	await page.getByRole('button', { name: 'Theme', exact: true }).click();
	const hex = page.getByLabel('Brand color, hex');
	const original = await hex.inputValue();
	await page
		.getByRole('radiogroup', { name: 'Preset' })
		.getByRole('radio', { name: 'Soft', exact: true })
		.click();
	await hex.fill('#broken');
	await hex.press('Enter');
	await expect(hex).toHaveAttribute('aria-invalid', 'true');
	await page.getByRole('button', { name: 'More', exact: true }).click();
	await page.getByRole('menuitem', { name: 'Start over' }).click();
	await expect(hex).toHaveValue(original);
	await expect(hex).not.toHaveAttribute('aria-invalid', 'true');
});
