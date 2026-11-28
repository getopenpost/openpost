import type { ComponentProps } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import Slider from './slider.svelte';

function callbacks() {
	return {
		onbegin: vi.fn(),
		oninput: vi.fn(),
		oncommit: vi.fn(),
		oncancel: vi.fn()
	};
}

function pointer(target: Element, type: string, clientX: number): void {
	const rect = target.getBoundingClientRect();
	target.dispatchEvent(
		new PointerEvent(type, {
			pointerId: 1,
			button: 0,
			isPrimary: true,
			bubbles: true,
			cancelable: true,
			clientX,
			clientY: rect.top + rect.height / 2
		})
	);
}

function htmlElement(element: Element): HTMLElement {
	if (!(element instanceof HTMLElement)) throw new Error('expected an HTMLElement');
	return element;
}

async function renderSlider(props: Partial<ComponentProps<typeof Slider>> = {}) {
	const gesture = callbacks();
	const screen = await render(Slider, {
		label: 'Opacity',
		value: 50,
		min: 0,
		max: 100,
		step: 1,
		...gesture,
		...props
	});
	const slider = screen.getByRole('slider', { name: 'Opacity' });
	return { screen, slider, element: htmlElement(slider.element()), gesture };
}

describe('editor Slider', () => {
	it('exposes its value, bounds and value text to assistive technology', async () => {
		const { slider } = await renderSlider({ valueText: '50 %' });

		await expect.element(slider).toHaveAttribute('aria-valuenow', '50');
		await expect.element(slider).toHaveAttribute('aria-valuemin', '0');
		await expect.element(slider).toHaveAttribute('aria-valuemax', '100');
		await expect.element(slider).toHaveAttribute('aria-valuetext', '50 %');
	});

	it('lands a track press under the pointer, previews the drag and commits once on release', async () => {
		const { element, gesture } = await renderSlider();
		const rect = element.getBoundingClientRect();

		pointer(element, 'pointerdown', rect.left);
		pointer(element, 'pointermove', rect.left + rect.width / 2);
		pointer(element, 'pointermove', rect.right + 40);
		pointer(element, 'pointerup', rect.right + 40);

		expect(gesture.onbegin).toHaveBeenCalledOnce();
		expect(gesture.oninput.mock.calls.map(([value]) => value)).toEqual([0, 50, 100]);
		expect(gesture.oncommit).toHaveBeenCalledExactlyOnceWith(100);
		expect(gesture.oncancel).not.toHaveBeenCalled();
	});

	it('cancels a drag on pointer cancel without committing', async () => {
		const { element, gesture } = await renderSlider();
		const rect = element.getBoundingClientRect();

		pointer(element, 'pointerdown', rect.left + 10);
		pointer(element, 'pointercancel', rect.left + 10);

		expect(gesture.oncancel).toHaveBeenCalledOnce();
		expect(gesture.oncommit).not.toHaveBeenCalled();
	});

	it('commits a held arrow key once on release and cancels on Escape', async () => {
		const { element, gesture } = await renderSlider();
		element.focus();

		await userEvent.keyboard('{ArrowRight>3/}');
		expect(gesture.onbegin).toHaveBeenCalledOnce();
		expect(gesture.oninput.mock.calls.map(([value]) => value)).toEqual([51, 52, 53]);
		expect(gesture.oncommit).toHaveBeenCalledExactlyOnceWith(53);

		await userEvent.keyboard('{Shift>}{ArrowUp>}');
		await userEvent.keyboard('{Escape}');
		await userEvent.keyboard('{/ArrowUp}{/Shift}');
		expect(gesture.oninput).toHaveBeenLastCalledWith(60);
		expect(gesture.oncancel).toHaveBeenCalledOnce();
		expect(gesture.oncommit).toHaveBeenCalledOnce();
	});

	it('keeps its own keys from editor shortcuts but lets Undo through', async () => {
		const { element } = await renderSlider();
		const reached: string[] = [];
		const listen = (event: KeyboardEvent) => reached.push(event.key);
		window.addEventListener('keydown', listen);
		element.focus();

		await userEvent.keyboard('{ArrowRight}{Control>}z{/Control}');
		window.removeEventListener('keydown', listen);

		expect(reached).toEqual(['Control', 'z']);
	});

	it('follows the reading direction in right-to-left layouts', async () => {
		const host = document.createElement('div');
		host.dir = 'rtl';
		document.body.append(host);
		const gesture = callbacks();
		const screen = await render(Slider, {
			target: host,
			props: {
				label: 'Opacity',
				value: 50,
				min: 0,
				max: 100,
				step: 1,
				...gesture
			}
		});
		const element = htmlElement(screen.getByRole('slider', { name: 'Opacity' }).element());
		element.focus();

		await userEvent.keyboard('{ArrowLeft}');
		expect(gesture.oncommit).toHaveBeenLastCalledWith(51);

		const rect = element.getBoundingClientRect();
		pointer(element, 'pointerdown', rect.right);
		pointer(element, 'pointerup', rect.right);
		expect(gesture.oncommit).toHaveBeenLastCalledWith(0);
		host.remove();
	});

	it('ignores input while disabled', async () => {
		const { slider, element, gesture } = await renderSlider({ disabled: true });
		const rect = element.getBoundingClientRect();

		pointer(element, 'pointerdown', rect.left);
		pointer(element, 'pointerup', rect.left);

		await expect.element(slider).toHaveAttribute('aria-disabled', 'true');
		expect(gesture.onbegin).not.toHaveBeenCalled();
	});
});
