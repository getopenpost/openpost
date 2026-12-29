import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import HueBand from './gpu-hue-band-control.svelte';

it('cancels the live hue frame and ignores late releases after a gesture is interrupted', async () => {
	const onlive = vi.fn();
	const oncommit = vi.fn();
	const screen = render(HueBand, {
		center: 90,
		width: 20,
		softness: 10,
		label: 'Hue',
		onlive,
		oncommit
	});
	const slider = screen.getByRole('slider').element();
	const pointer = (type: string, pointerId = 4) =>
		new PointerEvent(type, { bubbles: true, pointerId, clientX: 120 });
	try {
		for (const event of [
			new Event('blur'),
			new Event('contextmenu'),
			new KeyboardEvent('keydown', { key: 'Escape' }),
			pointer('lostpointercapture'),
			pointer('pointercancel')
		]) {
			slider.dispatchEvent(pointer('pointerdown'));
			window.dispatchEvent(pointer('pointerup', 9));
			expect(oncommit).not.toHaveBeenCalled();
			(event instanceof PointerEvent ? slider : window).dispatchEvent(event);
			window.dispatchEvent(pointer('pointerup'));
			expect(oncommit).toHaveBeenCalledExactlyOnceWith(90);
			oncommit.mockClear();
		}
		slider.dispatchEvent(pointer('pointerdown'));
		window.dispatchEvent(pointer('pointerup'));
		expect(oncommit).toHaveBeenCalledOnce();
		await new Promise(requestAnimationFrame);
		expect(onlive).not.toHaveBeenCalled();
	} finally {
		await screen.unmount();
	}
});
