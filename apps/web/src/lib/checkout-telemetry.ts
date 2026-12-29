import { captureTelemetryEvent, type TelemetryEventMap } from '@openpost/telemetry';

type CheckoutChoice = TelemetryEventMap['billing checkout opened'];
type CheckoutErrorKind = TelemetryEventMap['billing checkout failed']['error_kind'];

/**
 * Reports what only the browser sees of a checkout: the card form appeared, a
 * payment was sent, or something went wrong. The server reports the money.
 */
export function trackCheckout(
	choice: () => CheckoutChoice,
	capture: typeof captureTelemetryEvent = captureTelemetryEvent
) {
	let opened = false;
	let submitted = false;

	function markOpened() {
		if (!opened) capture('billing checkout opened', choice());
		opened = true;
	}

	function failed(errorKind: CheckoutErrorKind) {
		capture('billing checkout failed', { ...choice(), error_kind: errorKind });
	}

	function paddleEvent(name: string | undefined) {
		switch (name) {
			case 'checkout.loaded':
			case 'checkout.updated':
				// Paddle loads the form again for another color scheme or after a retry,
				// and some inline sessions emit checkout.updated without checkout.loaded.
				markOpened();
				return;
			case 'checkout.payment.initiated':
				markOpened();
				capture('billing checkout payment submitted', choice());
				submitted = true;
				return;
			case 'checkout.completed':
				// Zero-due trials and express wallets can complete without firing
				// checkout.payment.initiated. Record the submission once if missed.
				markOpened();
				if (!submitted) {
					capture('billing checkout payment submitted', choice());
					submitted = true;
				}
				return;
			case 'checkout.payment.failed':
				submitted = false;
				failed('payment_declined');
				return;
			case 'checkout.payment.error':
				submitted = false;
				failed('payment_error');
				return;
			case 'checkout.error':
				failed('form_error');
		}
	}

	return { failed, paddleEvent };
}
