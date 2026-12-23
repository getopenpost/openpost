import { expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import '../../routes/layout.css';
import PageTabs from './page-tabs.svelte';

const tabs = [
	{ id: 'workflows', href: '/workflows', label: 'Workflows' },
	{ id: 'connections', href: '/workflows/connections', label: 'Connections' }
];
const frame = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));
const slides = () =>
	document
		.getAnimations()
		.map((animation) => animation.effect)
		.filter((effect): effect is KeyframeEffect => effect instanceof KeyframeEffect)
		.filter((effect) => effect.pseudoElement === '::after' && effect.getKeyframes()[0]?.transform);

it('slides the mark on from the tab of the page before', async () => {
	document.documentElement.dataset.themeTabs = 'underline';
	const before = await render(PageTabs, { tabs, active: 'workflows', label: 'Automations' });
	await frame();
	expect(slides()).toHaveLength(0);
	await before.unmount();

	await render(PageTabs, { tabs, active: 'connections', label: 'Automations' });
	await frame();
	const [slide] = slides();
	expect(slide?.target?.textContent?.trim()).toBe('Connections');
	expect(String(slide?.getKeyframes()[0]?.transform)).toMatch(/^translateX\(-\d/);
	delete document.documentElement.dataset.themeTabs;
});
