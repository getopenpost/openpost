import { createRawSnippet } from 'svelte';
import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../routes/layout.css';
import PageHeader from './page-header.svelte';

const block = (id: string, width: number) =>
	createRawSnippet(() => ({
		render: () => `<div id="${id}" style="width:${width}px;height:32px"></div>`
	}));

it.each([
	['on the title row when they fit', 300, true],
	['on their own row when they do not', 640, false]
])('keeps actions clear of the title and views, %s', (_name, actionsWidth, sameRow) => {
	const box = document.createElement('div');
	box.style.cssText = 'width:976px;container-type:inline-size';
	document.body.append(box);
	render(PageHeader, {
		target: box,
		props: { title: 'Posts', views: block('views', 280), actions: block('actions', actionsWidth) }
	});
	const title = box.querySelector('h1')!.getBoundingClientRect();
	const views = box.querySelector('#views')!.getBoundingClientRect();
	const actions = box.querySelector('#actions')!.getBoundingClientRect();
	const edge = box.getBoundingClientRect().right;

	expect(views.left).toBeGreaterThan(title.right);
	expect(actions.right).toBeCloseTo(edge, 0);
	if (sameRow) expect(actions.left).toBeGreaterThan(views.right);
	else expect(actions.top).toBeGreaterThanOrEqual(views.bottom);
	box.remove();
});
