import { afterEach, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import Placement from '@openpost/ui/components/dialog/placement.fixture.svelte';
import '../../../../routes/layout.css';

afterEach(() => {
	document.documentElement.dir = '';
});

async function placedBox() {
	const content = document.querySelector<HTMLElement>('[data-testid="placed-dialog"]');
	expect(content).not.toBeNull();
	await Promise.all(content!.getAnimations().map((animation) => animation.finished));
	return content!.getBoundingClientRect();
}

const phoneCases = [
	{ name: 'a centred card', props: {}, edges: 'inset' },
	{
		name: 'a full-screen task',
		props: { mobileLayout: 'fullscreen', class: 'p-0 sm:max-w-4xl' },
		edges: 'flush'
	},
	{
		name: 'a bottom sheet',
		props: { mobileLayout: 'sheet', class: 'sm:max-w-lg' },
		edges: 'flush'
	},
	// Older call sites reset the inline start edge for phones; that must not push the box aside.
	{
		name: 'a legacy start-edge override',
		props: { class: 'start-0 translate-x-0 max-w-none sm:max-w-4xl' },
		edges: 'flush'
	}
] as const;

for (const dir of ['ltr', 'rtl'] as const) {
	for (const { name, props, edges } of phoneCases) {
		it(`keeps ${name} inside a ${dir} phone viewport`, async () => {
			await page.viewport(390, 844);
			document.documentElement.dir = dir;
			await render(Placement, props);
			const box = await placedBox();
			expect(box.left).toBeGreaterThanOrEqual(0);
			expect(box.right).toBeLessThanOrEqual(390);
			if (edges === 'flush') expect(box.width).toBe(390);
			else expect(Math.round(box.left)).toBe(Math.round(390 - box.right));
		});
	}
}

it('centres every layout as a card on a tablet', async () => {
	await page.viewport(768, 1024);
	document.documentElement.dir = 'rtl';
	await render(Placement, { mobileLayout: 'sheet', class: 'sm:max-w-lg' });
	const box = await placedBox();
	expect(box.width).toBe(512);
	// Centre within the fixed containing block the dialog is placed against: with classic
	// scrollbars (Linux Chromium) scroll locking can offset it from the window edges.
	const probe = document.body.appendChild(document.createElement('div'));
	probe.style.cssText = 'position:fixed;inset:0;pointer-events:none';
	const frame = probe.getBoundingClientRect();
	probe.remove();
	expect(Math.abs(box.left - frame.left - (frame.right - box.right))).toBeLessThanOrEqual(1);
	expect(Math.round(box.top)).toBe(Math.round(1024 - box.bottom));
});
