import { describe, expect, it } from 'vitest';
import { trackCheckout } from './checkout-telemetry';

describe('checkout telemetry', () => {
	it('reports the form once, every payment attempt, and the plan chosen at that moment', () => {
		let planID = 'founder';
		const sent: unknown[] = [];
		const checkout = trackCheckout(
			() => ({ plan_id: planID, billing_period: 'annual' }),
			(...event: unknown[]) => {
				sent.push(event);
			}
		);
		for (const name of [
			'checkout.loaded',
			'checkout.updated',
			'checkout.loaded',
			'checkout.payment.initiated',
			'checkout.payment.failed'
		]) {
			checkout.paddleEvent(name);
		}
		planID = 'team';
		checkout.paddleEvent('checkout.payment.initiated');
		checkout.paddleEvent('checkout.completed');

		const founder = { plan_id: 'founder', billing_period: 'annual' };
		expect(sent).toEqual([
			['billing checkout opened', founder],
			['billing checkout payment submitted', founder],
			['billing checkout failed', { ...founder, error_kind: 'payment_declined' }],
			['billing checkout payment submitted', { plan_id: 'team', billing_period: 'annual' }]
		]);
	});

	it('captures opened and payment submitted when Paddle skips checkout.loaded or payment.initiated', () => {
		const sent: unknown[] = [];
		const checkout = trackCheckout(
			() => ({ plan_id: 'founder', billing_period: 'monthly' }),
			(...event: unknown[]) => {
				sent.push(event);
			}
		);
		checkout.paddleEvent('checkout.updated');
		checkout.paddleEvent('checkout.completed');
		// Duplicate completion does not emit again.
		checkout.paddleEvent('checkout.completed');

		const founder = { plan_id: 'founder', billing_period: 'monthly' };
		expect(sent).toEqual([
			['billing checkout opened', founder],
			['billing checkout payment submitted', founder]
		]);
	});

	it('tells a declined payment, a payment error and a broken form apart', () => {
		const kinds: unknown[] = [];
		const checkout = trackCheckout(
			() => ({ plan_id: 'founder', billing_period: 'monthly' }),
			(...event: unknown[]) => {
				if (event[0] === 'billing checkout failed') kinds.push(event[1]);
			}
		);
		for (const name of [
			'checkout.payment.failed',
			'checkout.payment.error',
			'checkout.error',
			'checkout.payment.selected'
		]) {
			checkout.paddleEvent(name);
		}
		const founder = { plan_id: 'founder', billing_period: 'monthly' };
		expect(kinds).toEqual([
			{ ...founder, error_kind: 'payment_declined' },
			{ ...founder, error_kind: 'payment_error' },
			{ ...founder, error_kind: 'form_error' }
		]);
	});
});
