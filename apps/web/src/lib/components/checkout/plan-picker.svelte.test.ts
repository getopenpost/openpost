import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import PlanPicker from './plan-picker.svelte';
import OrderSummary from './order-summary.svelte';
import '../../../routes/layout.css';

afterEach(async () => {
	document.documentElement.removeAttribute('dir');
	document.documentElement.style.removeProperty('font-size');
	await page.viewport(1280, 800);
});

it('keeps the billing period, plan choices and tax-inclusive quote readable at phone width', async () => {
	await page.viewport(320, 960);
	document.documentElement.dir = 'rtl';
	document.documentElement.style.fontSize = '200%';
	const onchoose = vi.fn();
	const picker = await render(PlanPicker, { planID: 'founder', period: 'monthly', onchoose });
	await render(OrderSummary, {
		period: 'monthly',
		trialEndsAt: '2027-01-21T00:00:00Z',
		quote: { currency: 'JPY', dueToday: 0, recurring: 15900, recurringTax: 1445 }
	});

	const yearly = picker.getByRole('button', { name: /Yearly/ });
	await yearly.click();
	expect(onchoose).toHaveBeenCalledExactlyOnceWith('founder', 'annual');
	expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
	expect(yearly.element().scrollWidth).toBeLessThanOrEqual(yearly.element().clientWidth + 1);
});
