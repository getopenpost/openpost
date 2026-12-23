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

	function failed(errorKind: CheckoutErrorKind) {
		capture('billing checkout failed', { ...choice(), error_kind: errorKind });
	}

	function paddleEvent(name: string | undefined) {
		switch (name) {
			case 'checkout.loaded':
				// Paddle loads the form again for another color scheme or after a retry.
				if (!opened) capture('billing checkout opened', choice());
				opened = true;
				return;
			case 'checkout.payment.initiated':
				capture('billing checkout payment submitted', choice());
				return;
			case 'checkout.payment.failed':
				failed('payment_declined');
				return;
			case 'checkout.payment.error':
				failed('payment_error');
				return;
			case 'checkout.error':
				failed('form_error');
		}
	}

	return { failed, paddleEvent };
}
