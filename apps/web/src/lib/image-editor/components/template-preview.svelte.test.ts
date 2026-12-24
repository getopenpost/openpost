import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../../routes/layout.css';
import { blankImageEditorDocument, blankImageEditorPage, defaultTransform } from '../document';
import TemplatePreview from './template-preview.svelte';

function documentWithPage() {
	const document = blankImageEditorDocument({
		key: 'custom',
		name: 'Test',
		default_format: 'png',
		profiles: [],
		width_px: 400,
		height_px: 400
	});
	document.pages = [
		{
			...blankImageEditorPage('First'),
			id: 'page_retained',
			layers: [
				{
					id: 'shape',
					name: 'Shape',
					type: 'shape',
					visible: true,
					locked: false,
					opacity: 1,
					transform: defaultTransform(200, 200),
					shape: { kind: 'rectangle', fill: '#ff6b35', stroke: '', stroke_width: 0, radius: 0 }
				}
			]
		}
	];
	return document;
}

it('keeps showing a page thumbnail while it re-renders after the strip remounts', async () => {
	const document = documentWithPage();
	const props = { document, page: document.pages[0], cached: true, retainKey: 'page_retained' };
	const first = render(TemplatePreview, props);
	await expect.poll(() => first.container.querySelector('img'), { timeout: 10_000 }).not.toBeNull();
	first.unmount();

	// A fresh page object, as after Resize and copy replaces every page with a snapshot.
	const copy = structuredClone(document);
	const second = render(TemplatePreview, { ...props, document: copy, page: copy.pages[0] });
	expect(second.container.querySelector('img')).not.toBeNull();
});

it.each([
	['wider than the picture', 600, 200],
	['narrower than the picture', 200, 600]
])('keeps the picture proportions in a box %s', async (_name, width, height) => {
	const document = { ...documentWithPage(), width_px: 600, height_px: 400 };
	const box = globalThis.document.createElement('div');
	box.style.cssText = `width:${width}px;height:${height}px`;
	globalThis.document.body.append(box);
	render(TemplatePreview, { target: box, props: { document, page: document.pages[0] } });
	const frame = box.querySelector('[role="img"]')!;
	await expect.poll(() => frame.getBoundingClientRect().width).toBeGreaterThan(100);
	const size = frame.getBoundingClientRect();
	expect(size.width / size.height).toBeCloseTo(1.5, 1);
	expect(size.width).toBeLessThanOrEqual(width);
	expect(size.height).toBeLessThanOrEqual(height);
	box.remove();
});
