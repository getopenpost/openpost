import { afterEach, expect, it } from 'vitest';
import { trackOnScreenKeyboard } from './on-screen-keyboard';

class FakeViewport extends EventTarget {
	constructor(
		public width: number,
		public height: number
	) {
		super();
	}
	resize(width: number, height: number) {
		this.width = width;
		this.height = height;
		this.dispatchEvent(new Event('resize'));
	}
}

let stop = () => {};
afterEach(() => {
	stop();
	document.body.replaceChildren();
});

const keyboardOpen = () => document.documentElement.hasAttribute('data-keyboard-open');

function field(html: string) {
	const template = document.createElement('template');
	template.innerHTML = html;
	const element = template.content.firstElementChild;
	if (!(element instanceof HTMLElement)) throw new Error('The fixture must be one HTML element.');
	document.body.append(element);
	return element;
}

it('marks the document while a text field has focus and the keyboard takes the screen', async () => {
	const viewport = new FakeViewport(390, 844);
	stop = trackOnScreenKeyboard(viewport, document);
	const editor = field('<div contenteditable="true">Draft</div>');

	editor.focus();
	await Promise.resolve();
	expect(keyboardOpen()).toBe(false);

	viewport.resize(390, 500);
	expect(keyboardOpen()).toBe(true);

	editor.blur();
	await Promise.resolve();
	expect(keyboardOpen()).toBe(false);
});

it('ignores browser bars and controls that do not raise a keyboard', async () => {
	const viewport = new FakeViewport(390, 780);
	stop = trackOnScreenKeyboard(viewport, document);
	const input = field('<input type="text" />');
	input.focus();
	await Promise.resolve();
	viewport.resize(390, 844);
	viewport.resize(390, 760);
	expect(keyboardOpen()).toBe(false);

	const checkbox = field('<input type="checkbox" />');
	checkbox.focus();
	await Promise.resolve();
	viewport.resize(390, 480);
	expect(keyboardOpen()).toBe(false);
});

it('measures again after the screen rotates', async () => {
	const viewport = new FakeViewport(390, 844);
	stop = trackOnScreenKeyboard(viewport, document);
	field('<textarea></textarea>').focus();
	await Promise.resolve();
	viewport.resize(844, 390);
	expect(keyboardOpen()).toBe(false);
	viewport.resize(844, 200);
	expect(keyboardOpen()).toBe(true);
});
