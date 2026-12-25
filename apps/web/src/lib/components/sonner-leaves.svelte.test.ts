import { cleanup, render } from 'vitest-browser-svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { Toaster } from '@openpost/ui/components/sonner';
import { dismissToast, showToast } from '#lib/toast.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
	dismissToast();
	await vi.advanceTimersByTimeAsync(1000);
	vi.useRealTimers();
	await cleanup();
});

/** Shows a message and returns the list that Sonner watches the pointer on. */
async function shown(message: string): Promise<HTMLElement> {
	render(Toaster);
	await vi.advanceTimersByTimeAsync(0);
	showToast(message, 'success');
	await vi.advanceTimersByTimeAsync(50);
	expect(page.getByText(message).query()).not.toBeNull();
	return page.getByText(message).element().closest<HTMLElement>('[data-sonner-toaster]')!;
}

const pointer = (type: string, clientX: number) =>
	new MouseEvent(type, { clientX, clientY: 20, bubbles: type === 'mousemove' });

it('keeps a message under a moving pointer and lets it go once the pointer rests', async () => {
	const list = await shown('Colors match');
	list.dispatchEvent(pointer('mouseenter', 40));
	for (let step = 0; step < 6; step++) {
		await vi.advanceTimersByTimeAsync(3000);
		list.dispatchEvent(pointer('mousemove', 40 + step));
	}
	expect(page.getByText('Colors match').query()).not.toBeNull();

	// The browser repeats the last position while the page under the pointer changes.
	for (let second = 0; second < 60; second++) {
		await vi.advanceTimersByTimeAsync(1000);
		list.dispatchEvent(pointer('mousemove', 45));
	}
	expect(page.getByText('Colors match').query()).toBeNull();
});

it('lets a message go when a touch on it turns into a scroll', async () => {
	const list = await shown('Clip moved');
	list.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
	list.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true }));

	await vi.advanceTimersByTimeAsync(60_000);
	expect(page.getByText('Clip moved').query()).toBeNull();
});
