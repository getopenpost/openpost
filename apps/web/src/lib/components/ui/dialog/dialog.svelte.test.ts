import { afterEach, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import OpeningFocus from '@openpost/ui/components/dialog/opening-focus.fixture.svelte';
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

it.each([
	{ name: 'a centred card', props: {}, position: 'centre' },
	{
		name: 'a full-screen task',
		props: { mobileLayout: 'fullscreen', class: 'p-0 sm:max-w-4xl' },
		position: 'fullscreen'
	},
	{
		name: 'a bottom sheet',
		props: { mobileLayout: 'sheet', class: 'sm:max-w-lg' },
		position: 'bottom'
	}
] as const)('places $name inside an RTL phone viewport', async ({ props, position }) => {
	await page.viewport(390, 844);
	document.documentElement.dir = 'rtl';
	await render(Placement, props);
	const box = await placedBox();
	expect(box.left).toBeGreaterThanOrEqual(0);
	expect(box.right).toBeLessThanOrEqual(390);
	if (position === 'centre') {
		expect(Math.round(box.left)).toBe(Math.round(390 - box.right));
		expect(Math.round(box.top)).toBe(Math.round(844 - box.bottom));
	} else {
		expect(Math.round(box.width)).toBe(390);
		expect(Math.round(box.bottom)).toBe(844);
		if (position === 'fullscreen') expect(Math.round(box.top)).toBe(0);
	}
});

it('keeps enlarged RTL title text clear of the close button on a narrow phone', async () => {
	await page.viewport(320, 844);
	const root = document.documentElement;
	root.dir = 'rtl';
	const fontSize = root.style.fontSize;
	try {
		root.style.fontSize = '200%';
		await render(Placement, { title: 'تبديل مساحة العمل؟' });
		await placedBox();
		const dialog = document.querySelector('[data-testid="placed-dialog"]')!;
		const close = dialog.querySelector('button')!.getBoundingClientRect();
		const text = document.createRange();
		text.selectNodeContents(dialog.querySelector('[data-slot="dialog-title"]')!);
		for (const line of text.getClientRects()) {
			if (line.top < close.bottom) expect(line.left).toBeGreaterThanOrEqual(close.right);
		}
	} finally {
		root.style.fontSize = fontSize;
	}
});

it('centres a sheet as a card on a tablet', async () => {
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

it('stays centred while content loads, then grows downwards once it is in use', async () => {
	await page.viewport(1440, 900);
	const view = await render(Placement, { rows: 1 });
	await view.rerender({ rows: 2 });
	await expect
		.poll(async () => {
			const box = await placedBox();
			return Math.abs(box.top - (900 - box.bottom));
		})
		.toBeLessThanOrEqual(1);
	const small = await placedBox();

	document
		.querySelector('[data-testid="placed-dialog"]')!
		.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
	await view.rerender({ rows: 6 });
	await expect.poll(async () => (await placedBox()).height).toBeCloseTo(small.height + 160, 0);
	await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	expect((await placedBox()).top).toBeCloseTo(small.top, 0);

	await view.rerender({ rows: 40 });
	await expect.poll(async () => (await placedBox()).bottom).toBeCloseTo(900 - 16, 0);
	expect((await placedBox()).height).toBeCloseTo(640, 0);
});

it('never cuts off a picture that loads after the content was swapped', async () => {
	await page.viewport(1440, 900);
	const view = await render(Placement, { rows: 6 });
	const full = await placedBox();
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"/>';
	const source = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
	await view.rerender({ rows: 0, picture: source });
	const content = document.querySelector<HTMLElement>('[data-testid="placed-dialog"]')!;
	const picture = content.querySelector('img')!;
	await picture.decode();
	// Halfway through the ease the dialog heads for the loaded picture, not for the empty slot.
	const [ease] = content.getAnimations();
	ease?.pause();
	if (ease) ease.currentTime = 219;
	expect(content.offsetHeight).toBeGreaterThan(full.height);
	URL.revokeObjectURL(source);
});

it('gives a wide task room without touching the window edges', async () => {
	await page.viewport(1440, 900);
	const view = await render(Placement, { size: 'wide' });
	expect((await placedBox()).width).toBe(896);
	await page.viewport(800, 900);
	// On Linux and Windows the page keeps room for a scrollbar.
	await expect
		.poll(
			async () => document.documentElement.getBoundingClientRect().width - (await placedBox()).width
		)
		.toBe(32);
	view.unmount();
});

it('allows an outside focus choice while a nontrapping dialog opens', async () => {
	const outside = document.createElement('button');
	outside.textContent = 'Continue outside';
	document.body.append(outside);
	try {
		await render(OpeningFocus, {
			onOpenAutoFocus: () => queueMicrotask(() => outside.focus())
		});
		await new Promise<void>((resolve) =>
			requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
		);
		expect(document.activeElement).toBe(outside);
	} finally {
		outside.remove();
	}
});
