import { expect, it } from 'vitest';
import { paymentProblemAfter, type PaymentProblem } from './checkout-recovery.ts';

function after(...events: string[]) {
	return events.reduce<PaymentProblem | null>(paymentProblemAfter, null);
}

it('explains a refused payment until the next attempt', () => {
	expect(after('checkout.loaded', 'checkout.payment.initiated')).toBeNull();
	const declined = ['checkout.payment.initiated', 'checkout.payment.failed'];
	expect(after(...declined)).toBe('declined');
	expect(after('checkout.payment.initiated', 'checkout.payment.error')).toBe('failed');
	expect(after(...declined, 'checkout.payment.selected', 'checkout.updated')).toBe('declined');
	expect(after(...declined, 'checkout.payment.initiated')).toBeNull();
	expect(after(...declined, 'checkout.completed')).toBeNull();
});

it('leaves a broken form to the message that can load it again', () => {
	expect(after('checkout.payment.failed', 'checkout.error')).toBeNull();
});
