import type { ComponentProps } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import ScrubField from './scrub-field.svelte';
import SegmentedControl from './segmented-control.svelte';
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

	it('keeps a held arrow active when Shift is released', async () => {
		const { element, gesture } = await renderSlider();
		element.focus();
		await userEvent.keyboard('{Shift>}{ArrowUp>}{/Shift}');
		const committedEarly = gesture.oncommit.mock.calls.length;
		await userEvent.keyboard('{/ArrowUp}');
		expect(committedEarly).toBe(0);
		expect(gesture.oncommit).toHaveBeenCalledExactlyOnceWith(60);
	});

	it('cancels a preview when a slider becomes disabled mid-drag', async () => {
		const { screen, element, gesture } = await renderSlider();
		const { left, right } = element.getBoundingClientRect();
		pointer(element, 'pointerdown', left);
		await screen.rerender({ disabled: true });
		pointer(element, 'pointerup', right);
		expect(gesture.oncancel).toHaveBeenCalledOnce();
		expect(gesture.oncommit).not.toHaveBeenCalled();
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

function pressKey(element: Element | null, key: string): void {
	if (!(element instanceof HTMLElement)) throw new Error(`expected an HTMLElement for ${key}`);
	element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

describe('ScrubField keyboard', () => {
	it('preserves a decimal draft below the minimum while typing, then commits on blur', async () => {
		const onValueChange = vi.fn();
		const onValueCommit = vi.fn();
		const screen = await render(ScrubField, {
			ariaLabel: 'Width',
			value: 0.5,
			min: 0.02,
			max: 1,
			onValueChange,
			onValueCommit
		});
		const input = screen.getByRole('textbox', { name: 'Width' });
		await input.clear();
		await userEvent.type(input, '0');
		await expect.element(input).toHaveValue('0');
		expect(onValueChange).toHaveBeenLastCalledWith(0.02);
		await screen.rerender({ value: 0.02 });
		await expect.element(input).toHaveValue('0');
		await userEvent.type(input, '.70');
		await expect.element(input).toHaveValue('0.70');
		expect(onValueChange).toHaveBeenLastCalledWith(0.7);
		await screen.rerender({ value: 0.7 });
		await userEvent.keyboard('{Tab}');
		expect(onValueCommit).toHaveBeenCalledExactlyOnceWith(0.7);
		await expect.element(input).toHaveValue('0.70');
	});

	it('clamps a complete out-of-range draft on commit and cancels an empty draft', async () => {
		const onValueChange = vi.fn();
		const onValueCommit = vi.fn();
		const onValueCancel = vi.fn();
		const screen = await render(ScrubField, {
			ariaLabel: 'Width',
			value: 0.5,
			min: 0.02,
			max: 1,
			onValueChange,
			onValueCommit,
			onValueCancel
		});
		const input = screen.getByRole('textbox', { name: 'Width' });
		await input.clear();
		await userEvent.type(input, '2.50');
		await expect.element(input).toHaveValue('2.50');
		expect(onValueChange).toHaveBeenLastCalledWith(1);
		await userEvent.keyboard('{Enter}');
		expect(onValueCommit).toHaveBeenCalledExactlyOnceWith(1);

		await input.clear();
		await userEvent.keyboard('{Escape}');
		await expect.element(input).toHaveValue('0.50');
		expect(onValueCommit).toHaveBeenCalledTimes(1);
		expect(onValueCancel).toHaveBeenCalledOnce();
		expect(onValueChange).toHaveBeenLastCalledWith(0.5);
	});

	it('commits typed text on Enter and reverts on Escape', async () => {
		const onValueChange = vi.fn();
		const onValueCommit = vi.fn();
		const onValueCancel = vi.fn();
		const screen = await render(ScrubField, {
			ariaLabel: 'Opacity',
			value: 20,
			min: 0,
			max: 100,
			step: 1,
			onValueChange,
			onValueCommit,
			onValueCancel
		});
		const input = screen.getByRole('textbox', { name: 'Opacity' });
		await expect.element(input).toBeVisible();
		await input.click();
		await input.clear();
		await input.fill('42');
		pressKey(input.element(), 'Enter');
		expect(onValueCommit).toHaveBeenCalledWith(42);

		await input.click();
		await input.clear();
		await input.fill('77');
		pressKey(input.element(), 'Escape');
		// Escape drops the draft and restores the committed value.
		expect(onValueChange).toHaveBeenLastCalledWith(20);
		expect(onValueCancel).toHaveBeenCalled();
	});
});

it('cancels a scrub on lost capture and ignores the late release', async () => {
	const onValueCancel = vi.fn();
	const onValueCommit = vi.fn();
	const screen = await render(ScrubField, {
		ariaLabel: 'Width',
		value: 10,
		onValueCancel,
		onValueCommit
	});
	const input = screen.getByRole('textbox').element();
	pointer(input, 'pointerdown', 10);
	pointer(input, 'pointermove', 60);
	pointer(input, 'lostpointercapture', 60);
	pointer(input, 'pointerup', 60);
	expect(onValueCancel).toHaveBeenCalledOnce();
	expect(onValueCommit).not.toHaveBeenCalled();
});

it('starts mixed segments on the first enabled option and follows RTL arrows', async () => {
	const onchange = vi.fn();
	const screen = await render(SegmentedControl, {
		label: 'Position',
		value: null,
		options: [
			{ value: 'a', label: 'Before', disabled: true },
			{ value: 'b', label: 'Middle' },
			{ value: 'c', label: 'After' }
		],
		onchange
	});
	screen.getByRole('radiogroup').element().setAttribute('dir', 'rtl');
	await userEvent.tab();
	await expect.element(screen.getByRole('radio', { name: 'Middle' })).toHaveFocus();
	await userEvent.keyboard('{ArrowLeft}');
	expect(onchange).toHaveBeenCalledExactlyOnceWith('c');
	await expect.element(screen.getByRole('radio', { name: 'After' })).toHaveFocus();
});

describe('ScrubField suffix', () => {
	it('keeps the unit outside the typed value and parses without it', async () => {
		const onValueChange = vi.fn();
		const onValueCommit = vi.fn();
		const screen = await render(ScrubField, {
			ariaLabel: 'Duration',
			value: 12,
			min: 0,
			max: 100,
			step: 1,
			precision: 0,
			suffix: 's',
			ariaDescribedBy: 'external-hint',
			onValueChange,
			onValueCommit
		});
		const input = screen.getByRole('textbox', { name: 'Duration' });
		await expect.element(input).toHaveValue('12');
		await expect.element(screen.getByText('s')).toBeVisible();
		// The unit is announced alongside the caller's description, never typed.
		const described = input.element().getAttribute('aria-describedby');
		expect(described).toContain('external-hint');
		const ids = described!.split(/\s+/);
		expect(ids).toHaveLength(2);
		expect(document.getElementById(ids[0]!)?.textContent).toBe('s');
		await input.clear();
		await userEvent.type(input, '5');
		await expect.element(input).toHaveValue('5');
		expect(onValueChange).toHaveBeenLastCalledWith(5);
		await userEvent.keyboard('{Enter}');
		expect(onValueCommit).toHaveBeenCalledExactlyOnceWith(5);
	});
});

it('gives a disabled segment a reason and keeps the selected value', async () => {
	const onchange = vi.fn();
	const screen = render(SegmentedControl, {
		label: 'Placement',
		value: 'center',
		options: [
			{ value: 'before', label: 'Before cut', disabled: true, title: 'The clips are too short.' },
			{ value: 'center', label: 'Centered' }
		],
		onchange
	});
	const before = screen.getByRole('radio', { name: 'Before cut' });
	await expect.element(before).toHaveAttribute('aria-disabled', 'true');
	await expect.element(before).toHaveAccessibleDescription('The clips are too short.');

	// Not natively disabled, so the pointer still reaches it and its tooltip can open.
	expect(before.element().matches(':disabled')).toBe(false);
	await before.click({ force: true });
	expect(onchange).not.toHaveBeenCalled();
	await expect
		.element(screen.getByRole('radio', { name: 'Centered' }))
		.toHaveAttribute('aria-checked', 'true');
});
