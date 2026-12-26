import { afterEach, beforeEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import {
	THEME_COMPONENT_RECIPE_OPTIONS,
	type ThemeComponentRecipe
} from '@openpost/ui/themes/contracts';
import '../../routes/layout.css';
import Looks from './looks.fixture.svelte';

/** What each choice in a theme has to change, and where. */
const parts = {
	button: '[data-slot="button"]:not([data-action-intent="link"])',
	link: '[data-action-intent="link"]',
	input: '[data-slot="input"], [data-slot="textarea"], [data-slot="input-group"]',
	select: '[data-slot="select-trigger"]',
	card: '[data-slot="card"]',
	badge: '[data-slot="badge"]',
	checkbox: '[data-slot="checkbox"]',
	radio: '[data-slot="radio-group-item"]',
	switch: '[data-slot="switch"], [data-slot="switch-thumb"]',
	pagination: '[data-slot="pagination-link"]',
	list: '.item-row',
	dialog: '[data-slot="dialog-content"]',
	popover: '[data-slot="popover-content"]'
} satisfies Partial<Record<ThemeComponentRecipe, string>>;

/** Choices that are meant to look like another one here. */
const same: Partial<Record<ThemeComponentRecipe, readonly string[]>> = {
	// Paper needs a picture from the theme. Without a shadow a menu always keeps its line.
	card: ['paper'],
	popover: ['flat']
};

const root = document.documentElement;
const set = new Set<string>();

function wear(recipe: string, option: string) {
	root.setAttribute(`data-theme-${recipe}`, option);
	set.add(`data-theme-${recipe}`);
}

// A color still on its way to the next look would be read halfway.
const still = document.createElement('style');
still.textContent = '*, *::before { transition: none !important; animation: none !important; }';

beforeEach(async () => {
	document.head.append(still);
	await page.viewport(1200, 900);
});
afterEach(() => {
	still.remove();
	for (const name of set) root.removeAttribute(name);
	root.style.removeProperty('--theme-shadow-card');
	set.clear();
});

function drawn(selector: string) {
	const nodes = [...document.querySelectorAll(selector)];
	expect(nodes.length, selector).toBeGreaterThan(0);
	return nodes.map((node) =>
		[undefined, '::before'].map((part) => {
			const style = getComputedStyle(node, part);
			return [
				style.backgroundColor,
				style.backgroundImage,
				style.borderTopColor,
				style.borderBottomColor,
				style.borderTopLeftRadius,
				style.boxShadow,
				style.color,
				style.content,
				style.textDecorationLine,
				style.textDecorationColor
			].join('|');
		})
	);
}

it.each(Object.keys(parts) as (keyof typeof parts)[])(
	'draws every choice for %s differently',
	async (recipe) => {
		const open = recipe === 'dialog' || recipe === 'popover' ? recipe : undefined;
		await render(Looks, { open });
		root.style.setProperty('--theme-shadow-card', '0 6px 20px -10px rgb(0 0 0 / 0.2)');
		const options = THEME_COMPONENT_RECIPE_OPTIONS[recipe].filter(
			(option) => !same[recipe]?.includes(option)
		);
		const looks = new Map<string, string>();
		for (const option of options) {
			wear(recipe, option);
			const look = JSON.stringify(drawn(parts[recipe]));
			expect(looks.get(look), `${option} looks like`).toBeUndefined();
			looks.set(look, option);
		}
	}
);

const pixel = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;

/** The color someone sees once these are laid over each other. */
function over(...colors: string[]) {
	pixel.clearRect(0, 0, 1, 1);
	for (const color of colors) {
		pixel.fillStyle = color;
		pixel.fillRect(0, 0, 1, 1);
	}
	return [...pixel.getImageData(0, 0, 1, 1).data].slice(0, 3);
}

function light(color: number[]) {
	const [red, green, blue] = color.map((value) => {
		const part = value / 255;
		return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

it.each([
	['button', 'light'],
	['button', 'dark'],
	['badge', 'light'],
	['badge', 'dark']
] as const)('keeps the words on every %s readable, %s', async (recipe, scheme) => {
	root.classList.toggle('dark', scheme === 'dark');
	try {
		await render(Looks);
		const canvas = getComputedStyle(document.body).backgroundColor;
		for (const option of THEME_COMPONENT_RECIPE_OPTIONS[recipe]) {
			wear(recipe, option);
			for (const node of document.querySelectorAll(parts[recipe])) {
				const style = getComputedStyle(node);
				const fill = over('white', canvas, style.backgroundColor);
				const [low, high] = [
					light(fill),
					light(over('white', canvas, style.backgroundColor, style.color))
				].toSorted((one, other) => one - other);
				expect(
					(high + 0.05) / (low + 0.05),
					`${option} ${node.textContent}`
				).toBeGreaterThanOrEqual(4.5);
			}
		}
	} finally {
		root.classList.remove('dark');
	}
});
