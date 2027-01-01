/** Why the last payment attempt stopped: the bank refused it, or Paddle could not process it. */
export type PaymentProblem = 'declined' | 'failed';

/** What to say about the last payment attempt after this Paddle event. Null says nothing. */
export function paymentProblemAfter(
	current: PaymentProblem | null,
	event: string | undefined
): PaymentProblem | null {
	switch (event) {
		case 'checkout.payment.failed':
			return 'declined';
		case 'checkout.payment.error':
			return 'failed';
		case 'checkout.payment.initiated':
		case 'checkout.completed':
		case 'checkout.error':
			// A form that broke reports itself, with a way to load it again.
			return null;
		default:
			// Choosing another payment method keeps the advice that suggested it.
			return current;
	}
}
