import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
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
